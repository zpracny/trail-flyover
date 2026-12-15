/**
 * The player in a real browser: MapLibre with WebGL, the overlay, PNG and video export.
 * Headless Chromium (Playwright) renders with SwiftShader; tiles come from a local server
 * (test/browser/server.ts), so nothing here needs the network.
 *
 *   npm run test:browser       (once: npx playwright install chromium --only-shell)
 */
import { after, before, beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import { startServer, GROUND, TRAIL, type TestServer } from './server.ts';
import { section, TOLMIN_KOPER } from '../helpers/tracks.ts';
import type { TrackPoint } from '../../src/core/geo.ts';
import type { Map as LibreMap } from 'maplibre-gl';
import type {} from './page.ts'; // types of window.fly, window.hudFrames, … (nothing of it runs in Node)

const OUTPUT = { width: 360, height: 450 };
/** Shortest flight the planner makes (shorter requests are lengthened to it). */
const DURATION = 3;
/** 20 km down the Soča valley: a real, winding track, short enough to render quickly. */
const POINTS: TrackPoint[] = section(TOLMIN_KOPER, 0, 20);

let server: TestServer;
let browser: Browser;
let page: Page;
let errors: string[];

before(async () => {
    server = await startServer();
    browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
});

after(async () => {
    await browser?.close();
    await server?.close();
});

beforeEach(async () => {
    page = await browser.newPage({ viewport: { width: 800, height: 900 } });
    errors = [];
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    await page.goto(server.url);
    await page.waitForFunction(() => 'flyover' in window);
});

afterEach(async () => {
    await page.close();
    assert.deepEqual(errors, [], 'no errors in the page');
});

interface SetupOptions {
    mode?: '3d' | '2d';
    camera?: 'follow' | 'static';
}

/** Creates `window.fly` with local tiles, a magenta trail and a HUD that records each frame. */
async function setup(o: SetupOptions = {}) {
    await page.evaluate(async ({ points, o, output, duration, trail }) => {
        const { TrailFlyover } = window.flyover;
        window.hudFrames = [];
        const fly = new TrailFlyover(document.getElementById('stage')!, {
            maplibregl: window.maplibregl,
            output,
            pixelRatio: 1,
            mode: o.mode,
            basemap: {
                id: 'test', label: 'Test', tiles: [`${location.origin}/tiles/{z}/{x}/{y}.png`],
                tileSize: 256, maxzoom: 16, attribution: 'test tiles', hillshade: 0,
            },
            terrainUrl: `${location.origin}/dem/{z}/{x}/{y}.png`,
            colors: { trail },
            ghostTrail: false,
            flight: { duration, camera: o.camera },
            hud: (_ctx, f) => { window.hudFrames.push({ t: f.t, tip: f.tip, progress: f.progress }); },
        });
        window.fly = fly;
        await fly.load(points, { title: 'Test' });
    }, { points: POINTS, o, output: OUTPUT, duration: DURATION, trail: TRAIL });
}

/** Time at which the trail has covered `progress` (0–1) of the track. */
async function timeAtProgress(progress: number): Promise<number> {
    return page.evaluate(p => {
        const plan = window.fly.flightPlan!;
        const total = plan.track.s[plan.track.s.length - 1];
        let lo = 0, hi = plan.duration;
        for (let i = 0; i < 50; i++) {
            const mid = (lo + hi) / 2;
            if (plan.distanceAt(mid) < p * total) lo = mid;
            else hi = mid;
        }
        return hi;
    }, progress);
}

interface ImageCheck {
    width: number;
    height: number;
    /** Share of pixels close to one of the imagery colours. */
    ground: number;
    /** Pixels in the trail colour. */
    trail: number;
    /** Trail pixels within 25 px of the tip the overlay drew at. */
    trailNearTip: number;
    tip: { x: number; y: number } | null;
}

/** exportImage(t) in the page, then counts what the picture shows. */
async function checkImage(t: number): Promise<ImageCheck> {
    return page.evaluate(async ({ t, ground }) => {
        const blob = await window.fly.exportImage(t);
        const tip = window.hudFrames.at(-1)?.tip ?? null;
        const bmp = await createImageBitmap(blob);
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const ctx = c.getContext('2d')!;
        ctx.drawImage(bmp, 0, 0);
        const { data } = ctx.getImageData(0, 0, bmp.width, bmp.height);
        let g = 0, trail = 0, near = 0;
        for (let i = 0; i < data.length; i += 4) {
            const [r, gr, b] = [data[i], data[i + 1], data[i + 2]];
            if (r > 200 && gr < 90 && b > 200) {
                trail++;
                const x = (i / 4) % bmp.width, y = Math.floor(i / 4 / bmp.width);
                if (tip && Math.hypot(x - tip.x, y - tip.y) <= 25) near++;
            }
            // Lighting, fog and resampling shift the colours a little.
            if (ground.some(([R, G, B]) => Math.abs(r - R) + Math.abs(gr - G) + Math.abs(b - B) < 90)) g++;
        }
        return { width: bmp.width, height: bmp.height, ground: g / (data.length / 4), trail, trailNearTip: near, tip };
    }, { t, ground: GROUND as unknown as number[][] });
}

for (const [name, o] of [['3D flight', {}], ['2D map', { mode: '2d' }], ['whole track, static', { mode: '2d', camera: 'static' }]] as Array<[string, SetupOptions]>) {
    test(`${name}: load() shows the map, the trail and the tip on it`, async tc => {
        const before = { ...server.tiles };
        await setup(o);
        const duration = await page.evaluate(() => window.fly.duration);
        assert.ok(Math.abs(duration - DURATION) < 1e-6, `duration ${duration}`);
        // Times when the trail is half-way and nearly done (the tip is drawn only while it is under way).
        for (const progress of [0.5, 0.9]) {
            const t = await timeAtProgress(progress);
            const img = await checkImage(t);
            const at = `at ${progress * 100} % (t=${t.toFixed(2)}): ${JSON.stringify(img)}`;
            tc.diagnostic(at);
            assert.equal(img.width, OUTPUT.width);
            assert.equal(img.height, OUTPUT.height);
            assert.ok(img.ground > 0.2, `imagery covers the picture ${at}`);
            assert.ok(img.trail > 100, `trail drawn ${at}`);
            assert.ok(img.tip, `tip on screen ${at}`);
            assert.ok(img.trailNearTip > 0, `trail reaches the tip ${at}`);
        }
        assert.ok(server.tiles.imagery > before.imagery, 'imagery tiles were requested');
        if (o.mode !== '2d') assert.ok(server.tiles.dem > before.dem, 'terrain tiles were requested');
        else assert.equal(server.tiles.dem, before.dem, '2D with GPS elevations needs no DEM');
    });
}

// Regression (0.5.7): the overlay projects through the map. A seek right after load() moves the
// camera to where terrain tiles have not arrived yet; the overlay drawn then sits off the track
// until it is drawn again once the terrain is in.
test('seek() while paused: the overlay follows the terrain as it arrives', { timeout: 100000 }, async () => {
    await setup();
    const t = await timeAtProgress(0.9);
    const settled = await page.evaluate(async t => {
        const map = (window.fly as unknown as { map: LibreMap }).map;
        const idle = map.once('idle');
        window.fly.seek(t);
        const first = window.hudFrames.at(-1)!;
        // Let the map load the terrain there and redraw on its own (no further calls).
        await idle;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { first, last: window.hudFrames.at(-1)!, playing: window.fly.isPlaying };
    }, t);
    // exportImage() waits for every tile before drawing: where the tip really is.
    await checkImage(t);
    const exact = await page.evaluate(() => window.hudFrames.at(-1)!);
    assert.equal(settled.playing, false);
    assert.ok(Math.abs(settled.last.t - t) < 1e-6, `overlay at t=${settled.last.t}`);
    assert.ok(settled.last.tip && exact.tip, 'tip on screen');
    const off = Math.hypot(settled.last.tip.x - exact.tip.x, settled.last.tip.y - exact.tip.y);
    assert.ok(off < 3, `paused overlay ${off.toFixed(1)} px from where the tip is (first draw: ${JSON.stringify(settled.first.tip)}, settled: ${JSON.stringify(settled.last.tip)}, exact: ${JSON.stringify(exact.tip)})`);
});

/** Base64 transfer: Playwright moves strings faster than number arrays. */
async function exportVideo(format: 'mp4' | 'webm', fps: number) {
    const r = await page.evaluate(async ({ format, fps }) => {
        const progress: number[] = [];
        const v = await window.fly.exportVideo({ format, fps, onProgress: (p: number) => progress.push(p) });
        const bytes = new Uint8Array(await v.blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { b64: btoa(bin), mimeType: v.mimeType, extension: v.extension, codec: v.codec, stats: v.stats, lastProgress: progress.at(-1) };
    }, { format, fps });
    return { ...r, bytes: Buffer.from(r.b64, 'base64') };
}

// Software WebGL (SwiftShader) takes seconds per 3D frame, so only one export flies in 3D.
for (const [format, mode] of [['mp4', '3d'], ['webm', '2d']] as const) {
    test(`exportVideo(${format}, ${mode}): a playable file of the right length and size`, async t => {
        await setup({ mode });
        const fps = 4;
        const v = await exportVideo(format, fps);
        t.diagnostic(`${format} ${mode}: codec ${v.codec}, ${v.bytes.length} B, stats ${JSON.stringify(v.stats)}`);
        assert.equal(v.extension, format);
        assert.ok(v.mimeType.startsWith(`video/${format}`), v.mimeType);
        assert.equal(v.stats.frames, DURATION * fps + 1);
        // In 3D a SwiftShader frame can take longer than the player's 6 s wait for tiles, which
        // says more about software rendering than about the player: checked in 2D only.
        if (mode === '2d') assert.equal(v.stats.timeouts, 0, 'every frame got all its tiles');
        assert.equal(v.lastProgress, 1);

        const input = new Input({ source: new BufferSource(v.bytes), formats: ALL_FORMATS });
        const track = await input.getPrimaryVideoTrack();
        assert.ok(track, 'has a video track');
        assert.equal(track.displayWidth, OUTPUT.width);
        assert.equal(track.displayHeight, OUTPUT.height);
        const packets = await track.computePacketStats();
        assert.equal(packets.packetCount, DURATION * fps + 1);
        const duration = await input.computeDuration();
        assert.ok(Math.abs(duration - (DURATION + 1 / fps)) < 0.05, `duration ${duration}`);
        // The player is usable again afterwards.
        assert.equal(await page.evaluate(() => { window.fly.play(); return window.fly.isPlaying; }), true);
    });
}

test('exportVideo: aborting rejects with AbortError and leaves the player usable', async () => {
    await setup();
    const r = await page.evaluate(async () => {
        const ac = new AbortController();
        let error = '';
        try {
            await window.fly.exportVideo({ format: 'webm', fps: 10, signal: ac.signal, onProgress: (p: number) => { if (p > 0.2) ac.abort(); } });
        } catch (e) {
            error = (e as Error).name;
        }
        const png = await window.fly.exportImage(1);
        return { error, png: png.size };
    });
    assert.equal(r.error, 'AbortError');
    assert.ok(r.png > 0, 'exportImage works after the aborted export');
});

test('destroy() during load(): load settles, no map is left behind', async () => {
    const r = await page.evaluate(async ({ points }) => {
        const { TrailFlyover } = window.flyover;
        const stage = document.getElementById('stage')!;
        const fly = new TrailFlyover(stage, {
            maplibregl: window.maplibregl,
            output: { width: 360, height: 450 },
            basemap: { id: 'test', label: 'Test', tiles: [`${location.origin}/tiles/{z}/{x}/{y}.png`], tileSize: 256, maxzoom: 16, attribution: 'test', hillshade: 0 },
            terrainUrl: `${location.origin}/dem/{z}/{x}/{y}.png`,
        });
        const loading = fly.load(points).then(() => 'resolved', (e: Error) => e.name);
        await new Promise(res => setTimeout(res, 30));
        fly.destroy();
        const outcome = await Promise.race([loading, new Promise(res => setTimeout(() => res('hung'), 15_000))]);
        await new Promise(res => setTimeout(res, 500));
        return { outcome, canvases: stage.querySelectorAll('canvas').length };
    }, { points: POINTS });
    assert.notEqual(r.outcome, 'hung', 'load() settles after destroy()');
    assert.ok(r.outcome === 'resolved' || r.outcome === 'AbortError', `load() ended with ${r.outcome}`);
    assert.equal(r.canvases, 0, 'no canvas left in the container');
});

test('static 2D reuses its camera and switches raster → vector → raster', async () => {
    await setup({ mode: '2d', camera: 'static' });
    await page.route('**/planet', route => route.fulfill({ json: {
        tilejson: '3.0.0', tiles: [server.url + 'vector/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14,
    } }));
    // A single water polygon covering a whole MVT tile, extent 4096.
    const tile = Buffer.from('1a200a05776174657212121803220e0900001a804000008040ff3f000f2880207802', 'hex');
    await page.route('**/vector/**', route => route.fulfill({ body: tile, contentType: 'application/x-protobuf' }));
    const r = await page.evaluate(async () => {
        const f = window.fly;
        const map = (f as unknown as { map: LibreMap }).map;
        const base = map.getSource('base')!.serialize();
        let moves = 0;
        map.on('movestart', () => { moves++; });
        f.seek(0.7);
        f.seek(1.7);
        await f.update({ basemap: 'trailmetrics-dark', markers: true, trailStyle: 'signature' });
        const bmp = await createImageBitmap(await f.exportImage(1));
        const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!;
        ctx.drawImage(bmp, 0, 0);
        const pixel = [...ctx.getImageData(5, 5, 1, 1).data];
        await f.update({ basemap: { id: 'test', label: 'Test', tiles: (base as { tiles: string[] }).tiles,
            tileSize: 256, maxzoom: 16, attribution: 'test', hillshade: 0 }, trailStyle: 'classic' });
        return { moves, pixel, raster: map.getSource('base')!.type };
    });
    assert.equal(r.moves, 0);
    assert.equal(r.raster, 'raster');
    assert.deepEqual(r.pixel, [33, 67, 87, 255]);
});

test('2D without GPS heights samples DEM once, reuses it and exports a static video', async () => {
    await setup({ mode: '2d', camera: 'static' });
    const before = server.tiles.dem;
    await page.evaluate(async points => {
        await window.fly.load(points);
        await window.fly.update({ markers: true, direction: true, trailStyle: 'signature', visualStyle: 'cinematic' });
    }, POINTS.map(({ lon, lat }) => ({ lon, lat })));
    assert.ok(server.tiles.dem > before);
    const loaded = server.tiles.dem;
    const profile = await page.evaluate(async () => {
        await window.fly.update({ flight: { duration: 3 } });
        return window.fly.flightPlan?.profile?.max;
    });
    assert.ok(profile && profile > 0);
    assert.equal(server.tiles.dem, loaded);
    const result = await exportVideo('webm', 4);
    assert.equal(result.stats.frames, 13);
    assert.equal(result.stats.timeouts, 0);
    assert.ok(result.bytes.length > 1000);
});

test('moving route updates image style, glow and data colours without replacing the base', async () => {
    await setup({ mode: '2d' });
    const result = await page.evaluate(async () => {
        const f = window.fly;
        const map = (f as unknown as { map: LibreMap }).map;
        const base = map.getSource('base');
        await f.update({ visualStyle: 'mono', trailStyle: 'neon', direction: true, markers: true });
        const glow = !!map.getLayer('trail-glow');
        const saturation = map.getPaintProperty('base', 'raster-saturation');
        await f.exportImage(1.5);
        await f.update({ visualStyle: 'natural', trailStyle: 'gradient' });
        await f.exportImage(1.5);
        return { glow, saturation, retained: base === map.getSource('base'), off: !map.getLayer('trail-glow') };
    });
    assert.deepEqual(result, { glow: true, saturation: -1, retained: true, off: true });
});
