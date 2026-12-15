export type Quality = 'eco' | 'balanced' | 'ultra' | 'auto';
export interface PreviewStats {
    fps: number;
    frameP95Ms: number;
    /** Time to the first submitted frame, including planning, excluding late imagery. */
    loadMs: number;
    pixelRatio: number;
}

export class PreviewMonitor {
    private last = 0;
    private deltas: number[] = [];
    private slow = 0;
    private fast = 0;
    cap = Infinity;

    reset(cap = this.cap) {
        this.last = this.fast = this.slow = 0;
        this.deltas.length = 0;
        this.cap = cap;
    }

    sample(now: number, ratio: number, adaptive: boolean) {
        const dt = now - this.last;
        const first = !this.last;
        this.last = now;
        if (first || dt > 1000 || dt <= 0) return;
        this.deltas.push(dt);
        if (this.deltas.length < 45) return;
        const a = this.deltas.sort((x, y) => x - y);
        const fps = 1000 * a.length / a.reduce((x, y) => x + y, 0);
        const frameP95Ms = a[Math.floor(a.length * 0.95)];
        a.length = 0;
        if (adaptive) {
            this.slow = fps < 26 ? this.slow + 1 : 0;
            this.fast = fps > 48 ? this.fast + 1 : 0;
            if (this.slow >= 2) this.reset(Math.max(0.5, ratio - 0.25));
            if (this.fast >= 4) this.reset(ratio + 0.25);
        }
        return { fps, frameP95Ms };
    }
}
