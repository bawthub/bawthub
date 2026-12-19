"use client";

/**
 * TASK-2951: the assistant sheet's living orb. Three soft lobes in the bot's
 * colour, drawn on a canvas each frame:
 * - listening: the lobes swell and ripple with the mic level;
 * - thinking: a slow orbit with a light sweeping round the rim;
 * - speaking: a pulse that follows the reply's voice;
 * - done / error: settles to a calm glow.
 * Reduced motion draws one still frame per state.
 */

import { useEffect, useLayoutEffect, useRef } from "react";
import type { AssistPhase } from "./assistFlow";
import { cancelCappedFrame, requestCappedFrame } from "@/lib/cappedFrame";

export interface AssistOrbProps {
  phase: AssistPhase;
  /** 0..1 loudness right now: the mic while listening, the voice while speaking. */
  level: () => number;
  /** The bot's colour (#rrggbb). */
  color: string;
  size?: number;
}

function rgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0x22d3ee;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The bot's colour pushed brighter for the orb's core, and two neighbours for the lobes. */
export function orbPalette(hex: string): [string, string, string] {
  const [r, g, b] = rgb(hex);
  const lift = (v: number, k: number) => Math.round(v + (255 - v) * k);
  const core = `rgb(${lift(r, 0.35)},${lift(g, 0.35)},${lift(b, 0.35)})`;
  // Neighbours: rotate the channels for a related but distinct hue.
  const warm = `rgb(${lift(b, 0.2)},${lift(r, 0.2)},${lift(g, 0.2)})`;
  const cool = `rgb(${lift(g, 0.25)},${lift(b, 0.25)},${lift(r, 0.25)})`;
  return [core, warm, cool];
}

const LOBES = [
  { phase: 0, speed: 0.55, wobble: 3, offset: 0 },
  { phase: 2.1, speed: -0.42, wobble: 4, offset: 0.16 },
  { phase: 4.2, speed: 0.33, wobble: 5, offset: 0.12 },
];

export function AssistOrb({ phase, level, color, size = 132 }: AssistOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const phaseRef = useRef(phase);
  const levelRef = useRef(level);
  useLayoutEffect(() => {
    phaseRef.current = phase;
    levelRef.current = level;
  }, [phase, level]);
  const still = typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  // Still: redraw once per state. Animated: one loop for the sheet's life.
  const stillPhase = still ? phase : null;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(3, globalThis.devicePixelRatio || 1);
    const box = size * 1.6;
    canvas.width = Math.round(box * dpr);
    canvas.height = Math.round(box * dpr);
    ctx.scale(dpr, dpr);
    const [core, warm, cool] = orbPalette(color);
    const fills = [core, warm, cool];
    let smooth = 0;
    let raf = 0;
    const start = performance.now();

    const draw = (now: number) => {
      const t = (now - start) / 1000;
      const p = phaseRef.current;
      const raw = p === "listening" || p === "speaking" ? Math.min(1, Math.max(0, levelRef.current())) : 0;
      // Rise fast, fall slower, so speech reads as a swell rather than flicker.
      smooth += (raw - smooth) * (raw > smooth ? 0.35 : 0.08);
      const energy = still ? 0.15 : smooth;
      const cx = box / 2;
      const cy = box / 2;
      const base = size / 2;
      const breathe = still ? 0 : Math.sin(t * (p === "thinking" ? 2.4 : 1.3)) * 0.025;
      const scale = 0.86 + breathe + energy * 0.22 + (p === "done" || p === "error" ? -0.06 : 0);

      ctx.clearRect(0, 0, box, box);

      // Halo.
      const halo = ctx.createRadialGradient(cx, cy, base * 0.2, cx, cy, base * 1.45);
      halo.addColorStop(0, `${core.replace("rgb", "rgba").replace(")", `,${0.32 + energy * 0.3})`)}`);
      halo.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, box, box);

      ctx.globalCompositeOperation = "lighter";
      LOBES.forEach((lobe, i) => {
        const turn = still ? lobe.phase : lobe.phase + t * lobe.speed * (p === "thinking" ? 2.2 : 1);
        const ox = Math.cos(turn) * base * lobe.offset;
        const oy = Math.sin(turn) * base * lobe.offset;
        const r = base * scale * (1 - i * 0.08);
        const amp = (p === "listening" || p === "speaking" ? 0.04 + energy * 0.16 : 0.03) * (still ? 0 : 1);
        ctx.beginPath();
        for (let k = 0; k <= 72; k++) {
          const a = (k / 72) * Math.PI * 2;
          const wob = Math.sin(a * lobe.wobble + t * 2.6 + lobe.phase) * amp + Math.sin(a * 2 - t * 1.7 + i) * amp * 0.5;
          const rr = r * (1 + wob);
          const x = cx + ox + Math.cos(a) * rr;
          const y = cy + oy + Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        const g = ctx.createRadialGradient(cx + ox - r * 0.3, cy + oy - r * 0.35, r * 0.05, cx + ox, cy + oy, r);
        g.addColorStop(0, "rgba(255,255,255,0.55)");
        g.addColorStop(0.35, fills[i].replace("rgb", "rgba").replace(")", ",0.55)"));
        g.addColorStop(1, fills[i].replace("rgb", "rgba").replace(")", ",0.04)"));
        ctx.fillStyle = g;
        ctx.fill();
      });

      // Thinking: a bright arc sweeping the rim.
      if (p === "thinking" || p === "sending") {
        const a0 = still ? 0.6 : t * 3.1;
        ctx.lineCap = "round";
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(255,255,255,0.7)";
        ctx.beginPath();
        ctx.arc(cx, cy, base * scale * 1.08, a0, a0 + 1.1);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";

      if (!still) raf = requestCappedFrame(draw);
    };
    raf = requestCappedFrame(draw);
    return () => cancelCappedFrame(raf);
  }, [color, size, still, stillPhase]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      style={{ width: size * 1.6, height: size * 1.6, margin: -size * 0.3 }}
      className="pointer-events-none select-none"
    />
  );
}
