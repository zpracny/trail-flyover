/** Manual visual check with live providers and the public sample route. Run with node scripts/preview-styles.ts. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { startServer } from '../test/browser/server.ts';
import { TOLMIN_KOPER } from '../test/helpers/tracks.ts';
import type {} from '../test/browser/page.ts';

const server = await startServer();
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
    const page = await browser.newPage();
    page.on('pageerror', e => console.error(e.message));
    page.on('console', m => { if (m.type() === 'warning' && m.text().includes('TrailFlyover')) console.warn(m.text()); });
    const labels = JSON.parse(readFileSync('test/fixtures/tolmin-koper.places.json', 'utf8'));
    await page.goto(server.url);
    await page.waitForFunction(() => 'flyover' in window);
    mkdirSync('out', { recursive: true });
    for (const style of ['light', 'dark', 'cinematic']) {
        const data = await page.evaluate(async ({ style, points, labels }) => {
            window.fly?.destroy();
            const flat = style !== 'cinematic';
            const player = new window.flyover.TrailFlyover(document.getElementById('stage')!, {
                maplibregl: window.maplibregl, mode: flat ? '2d' : '3d',
                output: { width: 720, height: 900 }, pixelRatio: 1.25,
                basemap: flat ? 'trailmetrics-' + style : 'esri-satellite',
                visualStyle: 'cinematic', terrainMode: 'auto', markers: true,
                trailStyle: 'signature', locale: 'cs', labels,
                flight: { camera: flat ? 'static' : 'follow' },
            });
            window.fly = player;
            await player.load(points, { title: 'Tolmin – Koper', subtitle: 'Slovinsko · údolím Soči k moři' });
            const t = player.duration * (flat ? 0.79 : 0.29);
            player.seek(t);
            const blob = await player.exportImage(t);
            return new Promise<string>(resolve => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result).split(',')[1]);
                reader.readAsDataURL(blob);
            });
        }, { style, points: TOLMIN_KOPER, labels });
        writeFileSync('out/preview-' + style + '.png', Buffer.from(data, 'base64'));
        console.log(style, data.length);
    }
} finally {
    await browser.close();
    await server.close();
}
