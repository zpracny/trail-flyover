import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFlightPlan } from '../src/core/flightPlan.ts';
import { PreviewMonitor } from '../src/maplibre/performance.ts';
import { relief, terrainVisibility, vectorLayers, palettes, type MapTheme } from '../src/maplibre/styles.ts';
import { segmentColor, trailPaint } from '../src/maplibre/trail.ts';

const points = [{ lon: 14, lat: 49, ele: 300, time: 1000 }, { lon: 14.02, lat: 49, ele: 580, time: 600001 }];
test('adaptive preview steps down after sustained slow frames and recovers more slowly', () => {
    const m = new PreviewMonitor();
    let t = 10;
    m.sample(t, 1.5, true);
    for (let i = 0; i < 89; i++) { t += 50; m.sample(t, 1.5, true); }
    assert.equal(m.cap, Infinity);
    t += 50;
    assert.equal(m.sample(t, 1.5, true)?.fps, 20);
    assert.equal(m.cap, 1.25);
    for (let i = 0; i < 181; i++) { t += 16; m.sample(t, 1.25, true); }
    assert.equal(m.cap, 1.5);
    for (let i = 0; i < 181; i++) { t += 70; m.sample(t, 1.5, false); }
    assert.equal(m.cap, 1.5);
});

test('terrain exaggeration stays bounded and discounts a lone outlier', () => {
    const profile = buildFlightPlan(points).profile!;
    assert.equal(relief(null), 1.4);
    assert.ok(relief(profile) > 1.4);
    const flat = { ...profile, elevation: new Float64Array(100).fill(100) };
    flat.elevation[50] = 9000;
    assert.equal(relief(flat), 2);
    assert.equal(relief({ ...profile, elevation: Float64Array.from({ length: 100 }, (_, i) => i * 50) }), 1.15);
});

test('a ridge between camera and label hides the label, missing heights keep it visible', () => {
    const pose = buildFlightPlan(points).poseAt(3);
    pose.camera = { lon: 14, lat: 49, alt: 1000 };
    assert.equal(terrainVisibility(() => 0, pose, 1, 15, 49), 1);
    assert.equal(terrainVisibility(() => NaN, pose, 1, 15, 49), 1);
    assert.equal(terrainVisibility(lon => lon === 14.5 ? 700 : 0, pose, 1, 15, 49), 0);
});

test('route styles use physical data, with a solid fallback for tracks without readings', () => {
    const plan = buildFlightPlan(points);
    assert.notEqual(segmentColor(plan, 'elevation', 0), segmentColor(plan, 'elevation', plan.track.s.length - 1));
    assert.ok(segmentColor(plan, 'speed', 0));
    const bare = buildFlightPlan(points.map(({ lon, lat }) => ({ lon, lat })));
    for (const style of ['gradient', 'speed', 'elevation'] as const) assert.equal(segmentColor(bare, style, 0), undefined);
    assert.equal(trailPaint('neon', false, { trail: '#ffeedd' }, false).glow, false);
    assert.notEqual(trailPaint('signature', true).ghost, trailPaint('signature', false).ghost);
});

test('all vector palettes use unique layers and separate water from land', () => {
    for (const theme of Object.keys(palettes) as MapTheme[]) {
        const layers = vectorLayers(theme);
        assert.equal(new Set(layers.map(l => l.id)).size, layers.length);
        assert.notEqual(palettes[theme].land, palettes[theme].water);
    }
});
