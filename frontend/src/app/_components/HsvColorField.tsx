"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/**
 * In-app saturation/value square + hue slider. Replaces the native
 * `<input type="color">`, whose OS dialog (Windows/macOS) opens detached from
 * our UI and often ignores the seeded value — so editing always starts from
 * the current color, styled like the rest of the app.
 */

type HSV = [number, number, number]; // h 0–360, s 0–1, v 0–1

const HEX_RE = /^#[0-9a-f]{6}$/i;

function hexToHsv(hex: string): HSV {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return [h, max ? d / max : 0, max];
}

function hsvToHex([h, s, v]: HSV): string {
  const f = (k: number) => {
    const x = (k + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(x, 4 - x, 1));
  };
  return `#${[f(5), f(3), f(1)].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("")}`;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

interface HsvColorFieldProps {
  /** Current color as #rrggbb. Invalid values leave the field at its last color. */
  value: string;
  onChange: (hex: string) => void;
  className?: string;
}

export default function HsvColorField({ value, onChange, className = "" }: HsvColorFieldProps) {
  // Hue/saturation are kept locally so dragging through gray/black doesn't
  // collapse them (hex → hsv loses hue when s or v hits 0). External edits
  // (typed hex, preset click) re-seed from the hex.
  const [state, setState] = useState(() => ({
    hsv: HEX_RE.test(value) ? hexToHsv(value) : ([215, 0.25, 0.55] as HSV),
    hex: value.toLowerCase(),
  }));
  if (HEX_RE.test(value) && value.toLowerCase() !== state.hex) {
    setState({ hsv: hexToHsv(value), hex: value.toLowerCase() });
  }
  const [h, s, v] = state.hsv;
  const areaRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);

  const commit = (next: HSV) => {
    const hex = hsvToHex(next);
    setState({ hsv: next, hex });
    if (hex !== value.toLowerCase()) onChange(hex);
  };

  const fromArea = (event: PointerEvent<HTMLDivElement>) => {
    const rect = areaRef.current?.getBoundingClientRect();
    if (!rect) return;
    commit([h, clamp01((event.clientX - rect.left) / rect.width), 1 - clamp01((event.clientY - rect.top) / rect.height)]);
  };
  const fromHue = (event: PointerEvent<HTMLDivElement>) => {
    const rect = hueRef.current?.getBoundingClientRect();
    if (!rect) return;
    commit([clamp01((event.clientX - rect.left) / rect.width) * 359.9, s, v]);
  };
  // Pointer capture keeps a drag tracking even after the cursor leaves the control.
  const startDrag = (event: PointerEvent<HTMLDivElement>, handler: (event: PointerEvent<HTMLDivElement>) => void) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    handler(event);
  };
  const continueDrag = (event: PointerEvent<HTMLDivElement>, handler: (event: PointerEvent<HTMLDivElement>) => void) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) handler(event);
  };

  const areaKeys = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    const moves: Record<string, HSV> = {
      ArrowLeft: [h, clamp01(s - step), v],
      ArrowRight: [h, clamp01(s + step), v],
      ArrowUp: [h, s, clamp01(v + step)],
      ArrowDown: [h, s, clamp01(v - step)],
    };
    const next = moves[event.key];
    if (!next) return;
    event.preventDefault();
    commit(next);
  };
  const hueKeys = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 15 : 2;
    const delta = event.key === "ArrowRight" || event.key === "ArrowUp" ? step
      : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -step : 0;
    if (!delta) return;
    event.preventDefault();
    commit([(h + delta + 360) % 360, s, v]);
  };

  const thumb = "pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45),0_2px_6px_rgba(0,0,0,0.5)]";
  const focus = "focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950";

  return (
    <div className={`flex flex-col gap-3 ${className}`}>
      <div
        ref={areaRef}
        role="slider"
        tabIndex={0}
        aria-label="Saturation and brightness"
        aria-valuetext={`Saturation ${Math.round(s * 100)}%, brightness ${Math.round(v * 100)}%`}
        onKeyDown={areaKeys}
        onPointerDown={(event) => startDrag(event, fromArea)}
        onPointerMove={(event) => continueDrag(event, fromArea)}
        className={`relative h-36 w-full cursor-crosshair touch-none select-none rounded-xl border border-white/10 ${focus}`}
        style={{
          background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${h} 100% 50%))`,
        }}
      >
        <span className={thumb} style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%`, backgroundColor: state.hex }} />
      </div>
      <div
        ref={hueRef}
        role="slider"
        tabIndex={0}
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(h)}
        onKeyDown={hueKeys}
        onPointerDown={(event) => startDrag(event, fromHue)}
        onPointerMove={(event) => continueDrag(event, fromHue)}
        className={`relative h-3.5 w-full cursor-pointer touch-none select-none rounded-full border border-white/10 ${focus}`}
        style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
      >
        <span className={`${thumb} top-1/2`} style={{ left: `${(h / 360) * 100}%`, backgroundColor: `hsl(${h} 100% 50%)` }} />
      </div>
    </div>
  );
}
