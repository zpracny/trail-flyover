import type { FlightPlan } from '../core/flightPlan.ts';
import type { ScreenPoint } from '../hud/hud.ts';

export type TrailStyle = 'classic' | 'signature' | 'neon' | 'elevation' | 'gradient' | 'speed';
export type TrailColors = { trail: string; accent: string; ghost: string; casing: string };

export function trailPaint(style: TrailStyle = 'classic', light = false, overrides?: Partial<TrailColors>, glow?: boolean) {
    const classic = style === 'classic';
    const neon = style === 'neon';
    const color = neon ? '#4bfed3' : classic ? '#ff7a1a' : light ? '#ff6719' : '#ff872d';
    return {
        trail: color, accent: color,
        ghost: light ? '#4b5964' : '#ffffff',
        casing: classic ? '#4a2200' : light ? '#682810' : '#291b18',
        ...overrides,
        glow: glow ?? (neon || style === 'signature'),
        width: classic ? 5 : 6, outer: classic ? 8 : 9,
    };
}

type Paint = ReturnType<typeof trailPaint>;
const ramp = ['#2979ee', '#15adbf', '#43c577', '#efc842', '#ff852c', '#ea454e'];
export function segmentColor(plan: FlightPlan, style: TrailStyle | undefined, i: number): string | undefined {
    if (!style || style === 'classic' || style === 'signature' || style === 'neon') return;
    const { ele, s, timestamps } = plan.track;
    const window = Math.max(1, Math.round(30 / plan.meta.step));
    const a = Math.max(0, i - window), b = Math.min(s.length - 1, i + window);
    let value: number;
    if (style === 'speed') {
        if (!timestamps || timestamps[b] <= timestamps[a]) return;
        value = (s[b] - s[a]) * 3600 / (timestamps[b] - timestamps[a]) / 40;
    } else {
        const profile = plan.profile;
        if (!profile) return;
        value = style === 'gradient' ? 0.5 + (ele[b] - ele[a]) / (s[b] - s[a]) / 0.3 :
            (ele[i] - profile.min) / Math.max(1, profile.max - profile.min);
    }
    return ramp[Math.min(ramp.length - 1, Math.max(0, Math.floor(value * ramp.length)))];
}

type Project = (lon: number, lat: number) => ScreenPoint | null;

/** A static map retains its WebGL canvas. Project the route once and stroke only its visible prefix. */
export class StaticRoute {
    private points: { p: ScreenPoint; s: number; color: string }[] = [];

    constructor(plan: FlightPlan, project: Project, style: TrailStyle | undefined, paint: Paint) {
        const { lon, lat, s } = plan.track;
        for (let i = 0; i < lon.length; i++) {
            const p = project(lon[i], lat[i]);
            if (!p) continue;
            const prev = this.points.at(-1);
            if (prev && Math.hypot(p.x - prev.p.x, p.y - prev.p.y) < 0.5 && i < lon.length - 1) continue;
            this.points.push({ p, s: s[i], color: segmentColor(plan, style, i) ?? paint.trail });
        }
    }

    draw(ctx: CanvasRenderingContext2D, distance: number, tip: ScreenPoint, paint: Paint, ratio: number) {
        if (!this.points.length) return;
        const first = this.points[0];
        const path = new Path2D();
        path.moveTo(first.p.x, first.p.y);
        const runs = [{ path: new Path2D(), color: first.color }];
        runs[0].path.moveTo(first.p.x, first.p.y);
        for (const { p, s, color } of this.points) {
            if (s >= distance) break;
            path.lineTo(p.x, p.y);
            const run = runs[runs.length - 1];
            run.path.lineTo(p.x, p.y);
            if (color !== run.color) {
                const next = new Path2D();
                next.moveTo(p.x, p.y);
                runs.push({ path: next, color });
            }
        }
        path.lineTo(tip.x, tip.y);
        runs[runs.length - 1].path.lineTo(tip.x, tip.y);
        ctx.save();
        ctx.lineJoin = ctx.lineCap = 'round';
        if (paint.glow) {
            ctx.globalAlpha = 0.25;
            ctx.lineWidth = (paint.outer + 5) * ratio;
            ctx.strokeStyle = paint.trail;
            ctx.stroke(path);
            ctx.globalAlpha = 1;
        }
        ctx.lineWidth = paint.outer * ratio;
        ctx.strokeStyle = paint.casing;
        ctx.stroke(path);
        ctx.lineWidth = paint.width * ratio;
        for (const run of runs) {
            ctx.strokeStyle = run.color;
            ctx.stroke(run.path);
        }
        ctx.restore();
    }
}

export function drawMarkers(ctx: CanvasRenderingContext2D, plan: FlightPlan, project: Project, t: number, scale: number, paint: Paint) {
    const { lon, lat } = plan.track;
    const start = project(lon[0], lat[0]);
    const end = project(lon[lon.length - 1], lat[lat.length - 1]);
    const arrival = plan.duration - plan.meta.outro;
    const finish = Math.min(1, Math.max(0, (t - arrival) / 0.45));
    const loop = start && end && Math.hypot(start.x - end.x, start.y - end.y) < 42 * scale;
    for (const done of [false, true]) {
        const p = done ? end : start;
        if (!p || (loop && done !== (t >= arrival))) continue;
        ctx.save();
        ctx.translate(p.x, p.y);
        const size = scale * (done ? 1 + 0.35 * Math.sin(Math.PI * finish) : 1);
        ctx.scale(size, size);
        ctx.fillStyle = '#172328';
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (done) {
            ctx.fillStyle = '#fff';
            for (let i = 0; i < 9; i += 2) ctx.fillRect(i % 3 * 6 - 9, Math.floor(i / 3) * 6 - 9, 6, 6);
        } else {
            ctx.fillStyle = paint.accent;
            ctx.beginPath();
            ctx.moveTo(-5, -8); ctx.lineTo(9, 0); ctx.lineTo(-5, 8);
            ctx.fill();
        }
        ctx.restore();
    }
}

export function drawDirection(ctx: CanvasRenderingContext2D, plan: FlightPlan, distance: number, project: Project, tip: ScreenPoint, scale: number, paint: Paint) {
    const { lon, lat } = plan.track;
    const i = Math.min(lon.length - 1, Math.ceil((distance + 20) / plan.meta.step));
    const ahead = project(lon[i], lat[i]);
    if (!ahead || Math.hypot(ahead.y - tip.y, ahead.x - tip.x) < 0.1) return;
    ctx.save();
    ctx.translate(tip.x, tip.y);
    ctx.rotate(Math.atan2(ahead.y - tip.y, ahead.x - tip.x));
    ctx.scale(scale, scale);
    ctx.beginPath();
    ctx.moveTo(17, -8);
    ctx.lineTo(30, 0);
    ctx.lineTo(17, 8);
    ctx.closePath();
    ctx.fillStyle = paint.accent;
    ctx.fill();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.restore();
}
