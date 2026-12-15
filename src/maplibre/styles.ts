import type { LayerSpecification, SkySpecification } from 'maplibre-gl';
import { smoothstep } from '../core/geo.ts';
import type { CameraPose, ElevationSampler, ElevationProfile } from '../core/flightPlan.ts';

export type VisualStyle = 'natural' | 'cinematic' | 'alpine' | 'winter' | 'mono';
export type MapTheme = 'light' | 'dark' | 'outdoor' | 'mono';

export function relief(profile: ElevationProfile | null) {
    if (!profile) return 1.4;
    // Ignore isolated GPS spikes. Route relief is a proxy for the surrounding landscape.
    const z = profile.elevation.slice().sort();
    const span = z[Math.floor((z.length - 1) * 0.95)] - z[Math.floor((z.length - 1) * 0.05)];
    return Math.round((1.15 + 0.85 * Math.exp(-span / 500)) * 20) / 20;
}

export function atmosphere(style: VisualStyle = 'natural', snow = false): SkySpecification {
    const winter = snow || style === 'winter';
    const mono = style === 'mono';
    const film = style === 'cinematic' || style === 'alpine';
    const horizon = mono ? '#e5e6e7' : winter ? '#e7edf2' : film ? '#f3e8d9' : '#dce7ef';
    return {
        'sky-color': mono ? '#929ba3' : winter ? '#8fb0cf' : film ? '#578ab6' : '#6fa5dc',
        'horizon-color': horizon,
        'fog-color': film ? '#c2d5e4' : horizon,
        'sky-horizon-blend': film ? 0.76 : 0.6,
        'horizon-fog-blend': film ? 0.85 : 0.75,
        'fog-ground-blend': winter ? 0.75 : film ? 0.72 : 0.82,
        'atmosphere-blend': 0,
    };
}

export const grading = {
    natural: {},
    cinematic: { 'raster-saturation': -0.16, 'raster-contrast': 0.07, 'raster-brightness-min': 0.065 },
    alpine: { 'raster-saturation': -0.21, 'raster-contrast': 0.12, 'raster-brightness-min': 0.085, 'raster-hue-rotate': 6 },
    winter: { 'raster-saturation': -0.38, 'raster-brightness-min': 0.13 },
    mono: { 'raster-saturation': -1, 'raster-contrast': 0.09, 'raster-brightness-min': 0.05 },
};

export const palettes = {
    light: { land: '#f2f1eb', wood: '#cbdcc9', meadow: '#dfe9d5', water: '#9fccdf', town: '#e5e1d9', road: '#ffffff', edge: '#cfc8ba' },
    dark: { land: '#151c20', wood: '#22352f', meadow: '#1d2928', water: '#214357', town: '#252d32', road: '#49575c', edge: '#11181b' },
    outdoor: { land: '#ede9dc', wood: '#b8d2ac', meadow: '#d7e3bd', water: '#91c4df', town: '#e5d8c8', road: '#fffaf0', edge: '#b9a68c' },
    mono: { land: '#eaeaea', wood: '#d0d0d0', meadow: '#dddddd', water: '#b3b3b3', town: '#dedede', road: '#ffffff', edge: '#cacaca' },
};

/** OpenMapTiles schema. Text is drawn once by the route overlay. */
export function vectorLayers(theme: MapTheme): LayerSpecification[] {
    const p = palettes[theme];
    const layers: LayerSpecification[] = [
        { id: 'base-land', source: 'base', 'source-layer': 'landcover', type: 'fill',
          paint: { 'fill-color': ['match', ['get', 'class'], ['wood', 'forest'], p.wood, ['grass', 'farmland', 'scrub'], p.meadow, 'transparent'] } },
        { id: 'base-town', source: 'base', 'source-layer': 'landuse', type: 'fill', minzoom: 8,
          filter: ['in', 'class', 'residential', 'industrial', 'commercial'], paint: { 'fill-color': p.town } },
        { id: 'base-water', source: 'base', 'source-layer': 'water', type: 'fill', paint: { 'fill-color': p.water } },
        { id: 'base-river', source: 'base', 'source-layer': 'waterway', type: 'line', minzoom: 8,
          paint: { 'line-color': p.water, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 15, 2.4] } },
    ];
    for (const minor of [true, false]) {
        for (const edge of [true, false]) {
            const w = (minor ? 1.5 : 3) + (edge ? 1 : 0);
            layers.push({
                id: 'base-' + (minor ? 'street' : 'road') + (edge ? '-edge' : ''), type: 'line',
                source: 'base', 'source-layer': 'transportation', minzoom: minor ? 12 : 7,
                filter: minor ? ['in', 'class', 'tertiary', 'minor', 'service', 'path'] : ['in', 'class', 'motorway', 'trunk', 'primary', 'secondary'],
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: { 'line-color': edge ? p.edge : p.road, 'line-width': ['interpolate', ['linear'], ['zoom'], 7, w * 0.15, 14, w, 18, w * 2] },
            });
        }
    }
    return layers;
}

/** Approximate occlusion on the same DEM as the planner, independent of tile arrival. */
export function terrainVisibility(dem: ElevationSampler, pose: CameraPose, exag: number, lon: number, lat: number) {
    const cam = pose.camera;
    const target = dem(lon, lat) * exag;
    if (!Number.isFinite(target)) return 1;
    let obstruction = 0;
    for (let i = 1; i < 12; i++) {
        const f = i / 12;
        const z = dem(cam.lon + f * (lon - cam.lon), cam.lat + f * (lat - cam.lat)) * exag;
        if (Number.isFinite(z)) obstruction = Math.max(obstruction, z - (cam.alt + f * (target - cam.alt)));
    }
    return 1 - smoothstep((obstruction - 15) / 55);
}
