/**
 * The particle layer for Campus message tosses (TASK-2435): one transparent
 * canvas over the scene, created when a toss starts and removed when the last
 * particle and trail have faded, so an idle campus still runs no rAF. Every
 * live toss shares it. Particles are pooled and capped; the canvas never uses
 * blur or shadows (glow is a pre-drawn soft sprite), and devicePixelRatio is
 * capped at 2 so phones stay smooth.
 */
import { frameAt, type TossBeat, type TossPlan } from "./campusToss";

export interface StageView { x: number; y: number; k: number }

type Kind = "heart" | "star" | "puff" | "glow" | "label";

interface Particle {
  alive: boolean;
  kind: Kind;
  x: number; y: number; vx: number; vy: number;
  /** Gravity (px/s², world units) and velocity drag per second. */
  g: number; drag: number;
  age: number; life: number;
  size: number; grow: number;
  rot: number; vrot: number;
  color: string;
  /** Pop in with an overshoot instead of fading in. */
  pop: boolean;
  label: HTMLCanvasElement | null;
}

interface TrailPoint { x: number; y: number; t: number }

interface LiveToss {
  plan: TossPlan;
  anim: Animation;
  next: number;
  lastEmit: number;
  trail: TrailPoint[];
  onBeat: (beat: TossBeat) => void;
  done: boolean;
}

export const MAX_PARTICLES = 60;
const TRAIL_MS = 900;
export const PASTELS = ["#f9a8d4", "#fde68a", "#a7f3d0", "#bae6fd", "#ddd6fe", "#fecdd3"];

const HEART = new Path2D("M0 0.35 C-0.55 -0.1 -0.5 -0.62 0 -0.32 C0.5 -0.62 0.55 -0.1 0 0.35 Z");
const STAR = (() => {
  const p = new Path2D();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 0.22 : 0.5, a = (Math.PI * i) / 5 - Math.PI / 2;
    if (i) p.lineTo(Math.cos(a) * r, Math.sin(a) * r); else p.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  p.closePath();
  return p;
})();
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const pick = <T,>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)];

/** A soft round sprite in one colour, drawn once: the only "glow" we use. */
const glowCache = new Map<string, HTMLCanvasElement>();
function glowSprite(color: string): HTMLCanvasElement {
  let c = glowCache.get(color);
  if (c) return c;
  c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, color);
  g.addColorStop(0.35, color + "aa");
  g.addColorStop(1, color + "00");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  glowCache.set(color, c);
  return c;
}

/** Draw the plane's catch mark once at 3×. */
let catchLabel: HTMLCanvasElement | undefined;
function catchLabelSprite(): HTMLCanvasElement {
  if (catchLabel) return catchLabel;
  const c = document.createElement("canvas");
  const S = 3, W = 40, H = 34;
  c.width = W * S; c.height = H * S;
  const ctx = c.getContext("2d")!;
  ctx.scale(S, S);
  ctx.translate(W / 2, H / 2 - 2);
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.ellipse(0, 0, 11, 10, 0, 0, Math.PI * 2);
  ctx.moveTo(-3, 9); ctx.lineTo(-6, 15); ctx.lineTo(3, 9.5);
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#1e1b2e";
  ctx.lineWidth = 2;
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#e11d48";
  ctx.font = '900 14px ui-rounded, "SF Pro Rounded", system-ui, sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("!", 0, 1);
  catchLabel = c;
  return c;
}

export class TossStage {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private raf = 0;
  private last = 0;
  private tosses = new Set<LiveToss>();
  private pool: Particle[] = Array.from({ length: MAX_PARTICLES }, () => ({
    alive: false, kind: "puff", x: 0, y: 0, vx: 0, vy: 0, g: 0, drag: 0, age: 0, life: 1, size: 1, grow: 1,
    rot: 0, vrot: 0, color: "#fff", pop: false, label: null,
  }));
  private live = 0;

  constructor(private host: HTMLElement, private view: () => StageView) {}

  /** Follow a sprite animation: emit its beats and trail until it finishes. */
  add(plan: TossPlan, anim: Animation, onBeat: (beat: TossBeat) => void): void {
    this.tosses.add({ plan, anim, next: 0, lastEmit: 0, trail: [], onBeat, done: false });
    this.start();
  }

  /** Drop everything now (tab hidden, page left). */
  clear(): void {
    this.tosses.clear();
    for (const p of this.pool) p.alive = false;
    this.live = 0;
    this.stop();
  }

  get particlesAlive(): number { return this.live; }
  get running(): boolean { return this.raf !== 0; }

  private start() {
    if (this.raf) return;
    if (!this.canvas) {
      const c = document.createElement("canvas");
      c.setAttribute("aria-hidden", "true");
      c.className = "campus-toss-stage";
      this.host.appendChild(c);
      this.canvas = c;
      this.ctx = c.getContext("2d");
    }
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  private stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas?.remove();
    this.canvas = null;
    this.ctx = null;
  }

  private spawn(init: Partial<Particle> & { kind: Kind; x: number; y: number }): void {
    const p = this.pool.find((q) => !q.alive);
    if (!p) return;
    Object.assign(p, {
      alive: true, vx: 0, vy: 0, g: 0, drag: 0, age: 0, life: 700, size: 8, grow: 1, rot: 0, vrot: 0,
      color: "#fff", pop: false, label: null,
    }, init);
    this.live++;
  }

  private tick = (now: number) => {
    const dt = Math.min(50, now - this.last);
    this.last = now;
    for (const toss of this.tosses) this.follow(toss);
    for (const p of this.pool) {
      if (!p.alive) continue;
      p.age += dt;
      if (p.age >= p.life) { p.alive = false; this.live--; continue; }
      const s = dt / 1000;
      p.vy += p.g * s;
      const d = Math.max(0, 1 - p.drag * s);
      p.vx *= d; p.vy *= d;
      p.x += p.vx * s; p.y += p.vy * s;
      p.rot += p.vrot * s;
    }
    const trails = [...this.tosses].some((t) => t.trail.length > 0);
    if (!this.tosses.size && !this.live && !trails) { this.stop(); return; }
    this.draw(now);
    this.raf = requestAnimationFrame(this.tick);
  };

  /** Sync to the sprite's own clock so particles sit exactly on it. */
  private follow(toss: LiveToss) {
    const { plan, anim } = toss;
    const ct = anim.currentTime;
    const t = typeof ct === "number" ? ct : plan.total;
    const finished = anim.playState === "finished" || anim.playState === "idle" || t >= plan.total;
    while (toss.next < plan.beats.length && plan.beats[toss.next].at <= t) {
      const beat = plan.beats[toss.next++];
      this.burst(toss, beat);
      toss.onBeat(beat);
    }
    const now = performance.now();
    toss.trail = toss.trail.filter((p) => now - p.t < TRAIL_MS);
    const launch = plan.beats[0]?.at ?? 0;
    const land = plan.beats[plan.beats.length - 1]?.at ?? plan.total;
    if (!finished && plan.style !== "fade" && t > launch && t < land) {
      const f = frameAt(plan, t);
      toss.trail.push({ x: f.x, y: f.y, t: now });
      if (now - toss.lastEmit > 85) {
        toss.lastEmit = now;
        this.emitTrail(f.x, f.y);
      }
    }
    if (finished && !toss.done) {
      toss.done = true;
      // Beats the animation skipped past (it was finished early) still fire once.
      while (toss.next < plan.beats.length) toss.onBeat(plan.beats[toss.next++]);
    }
    if (toss.done && !toss.trail.length) this.tosses.delete(toss);
  }

  private emitTrail(x: number, y: number) {
    this.spawn({
      kind: Math.random() < 0.55 ? "heart" : "star", x: x + rand(-4, 4), y: y + rand(-2, 6),
      vx: rand(-14, 14), vy: rand(-6, 10), g: 34, drag: 1.2, life: rand(900, 1300), size: rand(6, 9),
      rot: rand(-0.4, 0.4), vrot: rand(-1.4, 1.4), color: pick(PASTELS), pop: true,
    });
  }

  private burst(toss: LiveToss, beat: TossBeat) {
    const { style } = toss.plan;
    const { x, y } = beat;
    if (style === "fade") return;
    if (beat.kind === "launch") {
      // A puff of cloud the plane bursts out of.
      for (let i = 0; i < 5; i++) {
        this.spawn({
          kind: "puff", x: x + rand(-6, 6), y: y + rand(-4, 4), vx: -toss.plan.dir * rand(10, 34) + rand(-12, 12),
          vy: rand(-14, 4), drag: 2.2, life: rand(650, 900), size: rand(14, 22), grow: 1.6, color: "#ffffff",
        });
      }
      return;
    }
    if (beat.kind === "loop") {
      for (let i = 0; i < 5; i++) {
        const a = (Math.PI * 2 * i) / 5;
        this.spawn({ kind: "star", x, y, vx: Math.cos(a) * 46, vy: Math.sin(a) * 46, g: 30, drag: 2.4, life: 800,
          size: 8, vrot: rand(-2, 2), color: pick(PASTELS), pop: true });
      }
      return;
    }
    this.spawn({ kind: "glow", x, y, life: 900, size: 64, grow: 1.25, color: "#fbcfe8" });
    this.spawn({ kind: "label", x: x + 12, y: y - 30, vy: -8, life: 1100, size: 26, pop: true,
      label: catchLabelSprite() });
  }

  private draw(now: number) {
    const c = this.canvas, ctx = this.ctx;
    if (!c || !ctx) return;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      c.style.width = `${w}px`; c.style.height = `${h}px`;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    const { x: vx, y: vy, k } = this.view();
    const base = [dpr * k, 0, 0, dpr * k, dpr * vx, dpr * vy] as const;

    // Trails under the particles.
    ctx.setTransform(...base);
    ctx.lineCap = "round";
    for (const toss of this.tosses) {
      const tr = toss.trail;
      if (tr.length < 2) continue;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([6, 6]);
      for (let i = 1; i < tr.length; i++) {
        const a = 1 - (now - tr[i].t) / TRAIL_MS;
        if (a <= 0) continue;
        ctx.globalAlpha = a * 0.85;
        ctx.strokeStyle = PASTELS[Math.floor(i / 6) % PASTELS.length];
        ctx.lineDashOffset = -i * 3;
        ctx.beginPath();
        ctx.moveTo(tr[i - 1].x, tr[i - 1].y);
        ctx.lineTo(tr[i].x, tr[i].y);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);

    for (const p of this.pool) {
      if (!p.alive) continue;
      const u = p.age / p.life;
      const fadeOut = u > 0.65 ? 1 - (u - 0.65) / 0.35 : 1;
      const popIn = p.pop ? Math.min(1, p.age / 220) : 1;
      const scale = (p.pop ? 1 + 2.4 * (popIn - 1) ** 3 + 1.4 * (popIn - 1) ** 2 : 1) * (1 + (p.grow - 1) * u);
      const size = p.size * scale;
      ctx.globalAlpha = Math.max(0, fadeOut);
      const cos = Math.cos(p.rot), sin = Math.sin(p.rot);
      ctx.setTransform(base[0] * cos, base[0] * sin, -base[0] * sin, base[0] * cos,
        base[0] * p.x + base[4], base[0] * p.y + base[5]);
      switch (p.kind) {
        case "heart": case "star":
          ctx.scale(size, size);
          ctx.fillStyle = p.color;
          ctx.fill(p.kind === "heart" ? HEART : STAR);
          break;
        case "puff": case "glow":
          ctx.globalAlpha = Math.max(0, fadeOut) * (p.kind === "glow" ? 0.55 * Math.sin(Math.PI * Math.min(1, u * 1.4)) : 0.8);
          ctx.drawImage(glowSprite(p.color), -size / 2, -size / 2, size, size);
          break;
        case "label":
          if (p.label) ctx.drawImage(p.label, -size / 2, -size * 0.425, size, size * 0.85);
          break;
      }
    }
    ctx.globalAlpha = 1;
  }
}
