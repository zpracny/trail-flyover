/**
 * A local web server for the browser tests: the bundled test page, MapLibre's worker, and map
 * tiles made up on the spot, so the tests need no network and always see the same map.
 *
 * - /tiles/{z}/{x}/{y}.png  imagery: a checkerboard of two greens (no magenta, see TRAIL)
 * - /dem/{z}/{x}/{y}.png    terrain (Terrarium): a gentle slope from 200 m to ~1000 m
 */
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { build } from 'esbuild';

/** Trail colour in the tests: pure magenta never appears in the generated imagery. */
export const TRAIL = '#ff00ff';
/** The two imagery colours. */
export const GROUND = [[46, 110, 60], [70, 140, 80]] as const;

/** Minimal PNG encoder (8-bit RGB, no filtering). */
export function png(width: number, height: number, pixel: (x: number, y: number) => readonly [number, number, number]): Buffer {
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
        const row = y * (width * 3 + 1);
        for (let x = 0; x < width; x++) raw.set(pixel(x, y), row + 1 + x * 3);
    }
    const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(body));
        return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr.set([8, 2, 0, 0, 0], 8); // 8 bit, RGB
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

/** Terrarium encoding: height = R·256 + G + B/256 − 32768. */
const terrarium = (h: number) => {
    const v = h + 32768;
    return [Math.floor(v / 256), Math.floor(v) % 256, Math.floor((v % 1) * 256)] as const;
};

function imageryTile(z: number, x: number, y: number) {
    // Squares of 32 px: plenty of edges for the map to show, the same at every zoom.
    return png(256, 256, (px, py) => GROUND[((px >> 5) + (py >> 5) + x + y + z) % 2]);
}

function demTile(z: number, y: number) {
    const n = 2 ** z;
    // Height depends on latitude only (rises to the north, ~720 m around the test track) and is
    // the same at every zoom, so the camera plan and the rendered terrain agree.
    return png(256, 256, (_px, py) => terrarium(200 + 800 * (1 - (y + py / 256) / n)));
}

export interface TestServer {
    url: string;
    /** Tile requests served so far (imagery and terrain). */
    tiles: { imagery: number; dem: number };
    close(): Promise<void>;
}

export async function startServer(): Promise<TestServer> {
    const bundle = await build({
        entryPoints: [new URL('page.ts', import.meta.url).pathname],
        bundle: true,
        format: 'esm',
        target: 'es2022',
        write: false,
        logLevel: 'error',
    });
    const files: Record<string, { type: string; body: Buffer | string }> = {
        '/': { type: 'text/html', body: '<!DOCTYPE html><meta charset="utf-8"><body style="margin:0"><div id="stage"></div><script type="module" src="main.js"></script>' },
        '/main.js': { type: 'text/javascript', body: Buffer.from(bundle.outputFiles[0].contents) },
        '/maplibre-gl-worker.mjs': {
            type: 'text/javascript',
            body: readFileSync(new URL('../../node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs', import.meta.url)),
        },
    };
    const tiles = { imagery: 0, dem: 0 };
    const cache = new Map<string, Buffer>();
    const server: Server = createServer((req, res) => {
        const path = new URL(req.url ?? '/', 'http://x').pathname;
        const m = /^\/(tiles|dem)\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(path);
        if (m) {
            const [z, x, y] = [Number(m[2]), Number(m[3]), Number(m[4])];
            if (m[1] === 'tiles') tiles.imagery++;
            else tiles.dem++;
            let body = cache.get(path);
            if (!body) {
                body = m[1] === 'tiles' ? imageryTile(z, x, y) : demTile(z, y);
                cache.set(path, body);
            }
            res.writeHead(200, { 'content-type': 'image/png', 'access-control-allow-origin': '*' });
            res.end(body);
            return;
        }
        const f = files[path];
        if (!f) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, { 'content-type': f.type });
        res.end(f.body);
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no address');
    return {
        url: `http://127.0.0.1:${addr.port}/`,
        tiles,
        close: () => new Promise<void>(r => {
            server.closeAllConnections();
            server.close(() => r());
        }),
    };
}
