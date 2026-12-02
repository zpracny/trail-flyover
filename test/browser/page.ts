/**
 * The page the browser tests drive: the library and MapLibre on `window`, nothing else.
 * Bundled by test/browser/server.ts; the tests call into it with page.evaluate().
 */
import * as maplibregl from 'maplibre-gl';
import * as flyover from '../../src/index.ts';

maplibregl.setWorkerUrl(new URL('maplibre-gl-worker.mjs', location.href).toString());

/** What the test HUD records for each overlay frame. */
export interface RecordedFrame {
    t: number;
    tip: flyover.HudFrame['tip'];
    progress: number;
}

declare global {
    interface Window {
        maplibregl: typeof maplibregl;
        flyover: typeof flyover;
        /** The player under test (set by the test). */
        fly: flyover.TrailFlyover;
        hudFrames: RecordedFrame[];
    }
}

window.maplibregl = maplibregl;
window.flyover = flyover;
