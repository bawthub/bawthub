"use client";

/**
 * The campus as one static SVG (TASK-2119): ground, paths and buildings in a
 * 2:1 dimetric projection with three-tone face shading. It repaints only when
 * the layout or a building's state changes; nothing in it animates, so an idle
 * campus costs nothing. Motion lives in the HTML layer above.
 */
import { memo } from "react";
import { groundCorners, project, type Building, type CampusLayout } from "./campusLayout";
import type { PlaceId } from "./campusModel";

type Pt = { x: number; y: number };
const pts = (list: Pt[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

/** Scale a #rrggbb colour's channels (one light source: top 1.2, right 1.0, left 0.72). */
export function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * k)));
  const r = ch((n >> 16) & 255), g = ch((n >> 8) & 255), b = ch(n & 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

interface Palette { wall: string; roof: string; trim: string }

const PALETTES: Record<Building["kind"], Palette> = {
  mansion: { wall: "#cdb999", roof: "#7a3b4c", trim: "#efe4cf" },
  lodge: { wall: "#86ad93", roof: "#33584a", trim: "#d9eadf" },
  house: { wall: "#9fb6cc", roof: "#3e5a7a", trim: "#e3ecf5" },
  cafe: { wall: "#d6a874", roof: "#c4544f", trim: "#f6e7cf" },
  // wall = curb, roof = rubber mat, trim = swing frame
  playground: { wall: "#b98552", roof: "#3c5470", trim: "#e8bf4f" },
};

const SLIDE = "#e2574c";
const SAND = "#d9c08a";
const CHAIN = "#c9d2de";

const DOWN: Palette = { wall: "#6c7380", roof: "#3b404a", trim: "#8a909b" };

const LIT = "#ffd47e";
const DARK_WINDOW = "#26303f";

export interface BuildingLook {
  /** Someone is inside: windows glow. */
  occupied: boolean;
}

function faceLeft(b: Building, z0: number, z1: number): Pt[] {
  const { x, y, w, d } = b;
  return [project(x, y + d, z0), project(x + w, y + d, z0), project(x + w, y + d, z1), project(x, y + d, z1)];
}

function faceRight(b: Building, z0: number, z1: number): Pt[] {
  const { x, y, w, d } = b;
  return [project(x + w, y + d, z0), project(x + w, y, z0), project(x + w, y, z1), project(x + w, y + d, z1)];
}

/** A window on the left (+y) face: a along the width, z up. */
function windowLeft(b: Building, a: number, z: number, ww: number, wh: number): Pt[] {
  const { x, y, d } = b;
  const yy = y + d + 0.01;
  return [project(x + a, yy, z), project(x + a + ww, yy, z), project(x + a + ww, yy, z + wh), project(x + a, yy, z + wh)];
}

/** A window on the right (+x) face: a along the depth. */
function windowRight(b: Building, a: number, z: number, ww: number, wh: number): Pt[] {
  const { x, y, w, d } = b;
  const xx = x + w + 0.01;
  return [project(xx, y + d - a, z), project(xx, y + d - a - ww, z), project(xx, y + d - a - ww, z + wh), project(xx, y + d - a, z + wh)];
}

function Roof({ b, pal }: { b: Building; pal: Palette }) {
  const { x, y, w, d, h } = b;
  if (b.kind === "lodge") {
    // Flat roof with a parapet lip.
    return (
      <>
        <polygon points={pts([project(x, y, h), project(x + w, y, h), project(x + w, y + d, h), project(x, y + d, h)])} fill={shade(pal.roof, 1.15)} />
        <polygon points={pts([project(x + 0.3, y + 0.3, h), project(x + w - 0.3, y + 0.3, h), project(x + w - 0.3, y + d - 0.3, h), project(x + 0.3, y + d - 0.3, h)])} fill={shade(pal.roof, 0.9)} />
      </>
    );
  }
  if (b.kind === "cafe") {
    // Striped awning sloping down over the front face.
    const stripes = 8;
    const out = [];
    for (let i = 0; i < stripes; i++) {
      const a0 = (w * i) / stripes, a1 = (w * (i + 1)) / stripes;
      out.push(
        <polygon key={i} fill={i % 2 ? pal.trim : pal.roof}
          points={pts([project(x + a0, y + d - 0.6, h + 0.5), project(x + a1, y + d - 0.6, h + 0.5), project(x + a1, y + d + 0.9, h - 0.2), project(x + a0, y + d + 0.9, h - 0.2)])} />,
      );
    }
    return (
      <>
        <polygon points={pts([project(x, y, h), project(x + w, y, h), project(x + w, y + d, h), project(x, y + d, h)])} fill={shade(pal.wall, 1.2)} />
        {out}
      </>
    );
  }
  // Hip roof (mansion) or gable (house), ridge along x.
  const rise = b.kind === "mansion" ? 2.6 : 1.8;
  const inset = b.kind === "mansion" ? d * 0.5 : 0;
  const r0 = project(x + inset, y + d / 2, h + rise);
  const r1 = project(x + w - inset, y + d / 2, h + rise);
  const c = {
    bl: project(x, y + d, h), br: project(x + w, y + d, h),
    fr: project(x + w, y, h), fl: project(x, y, h),
  };
  return (
    <>
      {/* back slope (barely visible), front slope (+y face), right end */}
      <polygon points={pts([c.fl, c.fr, r1, r0])} fill={shade(pal.roof, 0.85)} />
      <polygon points={pts([c.bl, c.br, r1, r0])} fill={shade(pal.roof, 1.0)} />
      <polygon points={pts([c.br, c.fr, r1])} fill={shade(pal.roof, 1.25)} />
      {b.kind === "house" && (
        // Gable end wall on the right face.
        <polygon points={pts([c.br, c.fr, r1])} fill={shade(pal.wall, 1.0)} />
      )}
      <line x1={r0.x} y1={r0.y} x2={r1.x} y2={r1.y} stroke={shade(pal.roof, 1.45)} strokeWidth={1.4} strokeLinecap="round" />
    </>
  );
}

function windowsFor(b: Building): { left: Pt[][]; right: Pt[][] } {
  const left: Pt[][] = [], right: Pt[][] = [];
  if (b.kind === "mansion") {
    for (const z of [0.7, 2.4]) {
      for (let a = 0.8; a < b.w - 1; a += 1.6) {
        if (z < 1 && a > b.w * 0.5 && a < b.w * 0.75) continue; // the door
        left.push(windowLeft(b, a, z, 0.8, 1.1));
      }
      for (let a = 0.8; a < b.d - 0.8; a += 1.6) right.push(windowRight(b, a, z, 0.8, 1.1));
    }
  } else if (b.kind === "house") {
    left.push(windowLeft(b, 0.5, 0.8, 0.9, 0.9));
    right.push(windowRight(b, 0.6, 0.8, 1.0, 0.9), windowRight(b, 2.3, 0.8, 1.0, 0.9));
  } else if (b.kind === "lodge") {
    for (let a = 0.6; a < b.w - 0.8; a += 1.5) left.push(windowLeft(b, a, 1.0, 0.9, 1.0));
    right.push(windowRight(b, 1.4, 1.0, 1.2, 1.0));
  } else {
    left.push(windowLeft(b, 0.4, 0.3, 1.4, 0.9));
  }
  return { left, right };
}

function door(b: Building): Pt[] {
  const width = b.kind === "mansion" ? 1.3 : 0.8;
  const height = b.kind === "mansion" ? 1.8 : b.kind === "cafe" ? 1.1 : 1.4;
  const a = b.w * 0.62 - width / 2;
  return windowLeft(b, a, 0, width, height);
}

/** A box from (x0, y0, z0) to (x1, y1, z1): left (+y) and right (+x) faces plus top. */
function Box({ x0, y0, z0, x1, y1, z1, fill }: { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number; fill: string }) {
  const b = { x: x0, y: y0, w: x1 - x0, d: y1 - y0 } as Building;
  return (
    <>
      <polygon points={pts(faceLeft(b, z0, z1))} fill={shade(fill, 0.72)} />
      <polygon points={pts(faceRight(b, z0, z1))} fill={fill} />
      <polygon points={pts([project(x0, y0, z1), project(x1, y0, z1), project(x1, y1, z1), project(x0, y1, z1)])} fill={shade(fill, 1.2)} />
    </>
  );
}

function Line({ a, b, color, width }: { a: Pt; b: Pt; color: string; width: number }) {
  return <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={width} strokeLinecap="round" />;
}

/**
 * The Playground lot (TASK-2190): a curbed rubber mat with a swing set and a
 * slide at the back and a sandbox at the front-left. Bots stand on the mat.
 */
const PlaygroundShape = memo(function PlaygroundShape({ b, look, ground = true }: { b: Building; look: BuildingLook; ground?: boolean }) {
  const pal = PALETTES.playground;
  const { x, y, w, d, h } = b;
  const extra = Math.max(0, b.lawnDepth);
  const frame = look.occupied ? shade(pal.trim, 1.1) : pal.trim;
  // Swing set: A-frames at both ends, a top bar, two seats on chains.
  const sx0 = x + 0.5, sx1 = x + 2.9, sy = y + 0.9, top = h + 2.2;
  const legs = [sx0, sx1].flatMap((ax) => [
    { a: project(ax, sy - 0.45, h), b: project(ax, sy, top) },
    { a: project(ax, sy + 0.45, h), b: project(ax, sy, top) },
  ]);
  const seats = [x + 1.2, x + 2.2];
  // Slide: ladder up to a platform, chute down toward -x.
  const lx = x + 5.3, ly0 = y + 0.7, ly1 = y + 1.3, deck = h + 1.9;
  return (
    <g data-building={b.id}>
      {ground && extra > 0 && (
        <polygon points={pts([project(x - 0.4, y + d), project(x + w + 0.4, y + d), project(x + w + 0.4, y + d + extra), project(x - 0.4, y + d + extra)])}
          fill="#20382e" stroke="#2c4a3c" strokeWidth={1} />
      )}
      <polygon points={pts([project(x + 0.2, y + d, 0), project(x + w + 0.5, y + d, 0), project(x + w + 0.5, y + d + 0.5, 0), project(x + 0.2, y + d + 0.5, 0)])}
        fill="#000" opacity={0.25} />
      {/* curb and mat */}
      <polygon points={pts(faceLeft(b, 0, h))} fill={shade(pal.wall, 0.72)} />
      <polygon points={pts(faceRight(b, 0, h))} fill={pal.wall} />
      <polygon points={pts([project(x, y, h), project(x + w, y, h), project(x + w, y + d, h), project(x, y + d, h)])} fill={shade(pal.wall, 1.15)} />
      <polygon points={pts([project(x + 0.25, y + 0.25, h), project(x + w - 0.25, y + 0.25, h), project(x + w - 0.25, y + d - 0.25, h), project(x + 0.25, y + d - 0.25, h)])} fill={pal.roof} />
      {/* swing set */}
      {legs.map((l, i) => <Line key={`leg${i}`} a={l.a} b={l.b} color={shade(frame, i % 2 ? 1 : 0.8)} width={2} />)}
      <Line a={project(sx0, sy, top)} b={project(sx1, sy, top)} color={frame} width={2.4} />
      {seats.map((sx) => (
        <g key={sx}>
          <Line a={project(sx, sy - 0.12, top)} b={project(sx, sy - 0.12, h + 0.6)} color={CHAIN} width={0.8} />
          <Line a={project(sx + 0.45, sy - 0.12, top)} b={project(sx + 0.45, sy - 0.12, h + 0.6)} color={CHAIN} width={0.8} />
          <Line a={project(sx - 0.05, sy - 0.12, h + 0.6)} b={project(sx + 0.5, sy - 0.12, h + 0.6)} color={SLIDE} width={2.6} />
        </g>
      ))}
      {/* slide: chute, deck, ladder */}
      <polygon points={pts([project(x + 3.2, ly0, h + 0.1), project(lx - 0.6, ly0, deck), project(lx - 0.6, ly1, deck), project(x + 3.2, ly1, h + 0.1)])} fill={SLIDE} />
      <Line a={project(x + 3.2, ly1, h + 0.1)} b={project(lx - 0.6, ly1, deck)} color={shade(SLIDE, 1.25)} width={1.4} />
      <Box x0={lx - 0.6} y0={ly0} z0={deck - 0.12} x1={lx} y1={ly1} z1={deck} fill={shade(SLIDE, 0.85)} />
      {[ly0, ly1].map((ry) => <Line key={ry} a={project(lx, ry, h)} b={project(lx, ry, deck + 0.4)} color={frame} width={1.8} />)}
      {[0.5, 1.0, 1.5].map((z) => <Line key={z} a={project(lx + 0.01, ly0, h + z)} b={project(lx + 0.01, ly1, h + z)} color={shade(frame, 0.85)} width={1.2} />)}
      {/* sandbox, front-left */}
      <Box x0={x + 0.45} y0={y + d - 1.5} z0={h} x1={x + 1.9} y1={y + d - 0.4} z1={h + 0.3} fill={pal.wall} />
      <polygon points={pts([project(x + 0.6, y + d - 1.35, h + 0.3), project(x + 1.75, y + d - 1.35, h + 0.3), project(x + 1.75, y + d - 0.55, h + 0.3), project(x + 0.6, y + d - 0.55, h + 0.3)])} fill={SAND} />
    </g>
  );
});

const BuildingShape = memo(function BuildingShape({ b, look, ground = true }: { b: Building; look: BuildingLook; ground?: boolean }) {
  if (b.kind === "playground") return <PlaygroundShape b={b} look={look} ground={ground} />;
  const down = b.state === "down";
  const pal = down ? DOWN : PALETTES[b.kind];
  const { x, y, w, d, h } = b;
  const lit = look.occupied && !down;
  const win = windowsFor(b);
  const pad = 0.7;
  const cx = x + w / 2;
  const lx0 = Math.min(x - pad, cx - b.lawnHalfWidth);
  const lx1 = Math.max(x + w + pad, cx + b.lawnHalfWidth);
  const ly1 = y + d + b.lawnDepth;
  return (
    <g data-building={b.id} opacity={b.state === "unknown" && !b.configured ? 0.8 : 1}>
      {/* lawn pad (sized to who stands on it) + contact shadow */}
      {ground && <polygon points={pts([project(lx0, y - pad), project(lx1, y - pad), project(lx1, ly1), project(lx0, ly1)])}
        fill={b.kind === "cafe" ? "#3a3550" : "#20382e"} stroke="#2c4a3c" strokeWidth={1} />}
      <polygon points={pts([project(x + 0.2, y + d, 0), project(x + w + 0.6, y + d, 0), project(x + w + 0.6, y + d + 0.7, 0), project(x + 0.2, y + d + 0.7, 0)])}
        fill="#000" opacity={0.28} />
      <polygon points={pts(faceLeft(b, 0, h))} fill={shade(pal.wall, 0.72)} />
      <polygon points={pts(faceRight(b, 0, h))} fill={shade(pal.wall, 1.0)} />
      {/* trim band under the eaves */}
      <polygon points={pts(faceLeft(b, h - 0.18, h))} fill={shade(pal.trim, 0.8)} />
      <polygon points={pts(faceRight(b, h - 0.18, h))} fill={pal.trim} />
      {win.left.map((p, i) => (
        <polygon key={`l${i}`} points={pts(p)} fill={lit ? LIT : DARK_WINDOW} opacity={lit ? 0.92 : 1} />
      ))}
      {win.right.map((p, i) => (
        <polygon key={`r${i}`} points={pts(p)} fill={lit ? shade(LIT, 1.05) : shade(DARK_WINDOW, 1.15)} opacity={lit ? 0.95 : 1} />
      ))}
      <polygon points={pts(door(b))} fill={shade(pal.roof, 0.6)} />
      <Roof b={b} pal={pal} />
      {b.kind === "mansion" && <Chimneys b={b} pal={pal} />}
      {down && <Boards b={b} />}
      {b.state === "recreating" && <Scaffold b={b} />}
    </g>
  );
});

function Chimneys({ b, pal }: { b: Building; pal: Palette }) {
  return (
    <>
      {[0.22, 0.78].map((f) => {
        const cx = b.x + b.w * f, cy = b.y + b.d * 0.35, z0 = b.h + 1.2, z1 = b.h + 3.1;
        const cb: Building = { ...b, x: cx, y: cy, w: 0.7, d: 0.7 };
        return (
          <g key={f}>
            <polygon points={pts(faceLeft(cb, z0, z1))} fill={shade(pal.trim, 0.7)} />
            <polygon points={pts(faceRight(cb, z0, z1))} fill={shade(pal.trim, 0.9)} />
            <polygon points={pts([project(cx, cy, z1), project(cx + 0.7, cy, z1), project(cx + 0.7, cy + 0.7, z1), project(cx, cy + 0.7, z1)])} fill={shade(pal.trim, 1.05)} />
          </g>
        );
      })}
    </>
  );
}

function Boards({ b }: { b: Building }) {
  const p = faceRight(b, 0.3, b.h - 0.4);
  return (
    <g stroke="#c7a46b" strokeWidth={2.2} strokeLinecap="round" opacity={0.85}>
      <line x1={p[0].x} y1={p[0].y} x2={p[2].x} y2={p[2].y} />
      <line x1={p[1].x} y1={p[1].y} x2={p[3].x} y2={p[3].y} />
    </g>
  );
}

function Scaffold({ b }: { b: Building }) {
  const p = faceRight(b, 0, b.h + 0.6);
  return (
    <polygon points={pts(p)} fill="none" stroke="#f2b84b" strokeWidth={1.4} strokeDasharray="4 3" opacity={0.9} />
  );
}

export interface CampusArtProps {
  layout: CampusLayout;
  looks: Record<string, BuildingLook>;
  /** Paths: from the mansion door to every other building's door. */
  paths: Array<{ id: string; d: string }>;
  portrait?: boolean;
  onActivate: (id: PlaceId) => void;
  buildingRef: (id: PlaceId, el: SVGGElement | null) => void;
}

export const CampusArt = memo(function CampusArt({ layout, looks, paths, portrait = false, onActivate, buildingRef }: CampusArtProps) {
  const { minX, minY, maxX, maxY } = layout.bounds;
  const ordered = [...layout.buildings].sort((a, b) => (a.x + a.w + a.y + a.d) - (b.x + b.w + b.y + b.d));
  // Ground plate: a big rounded diamond under the whole campus.
  return (
    <svg
      aria-hidden
      className="absolute left-0 top-0 overflow-visible"
      width={maxX - minX}
      height={maxY - minY}
      viewBox={`${minX} ${minY} ${maxX - minX} ${maxY - minY}`}
      style={{ transform: `translate(${minX}px, ${minY}px)` }}
    >
      <defs>
        <radialGradient id="campus-ground" cx="50%" cy="45%" r="65%">
          <stop offset="0%" stopColor="#1e2b3f" />
          <stop offset="70%" stopColor="#151e2d" />
          <stop offset="100%" stopColor="#0d1320" />
        </radialGradient>
      </defs>
      <ellipse cx={(minX + maxX) / 2} cy={(minY + maxY) / 2 + 30} rx={(maxX - minX) * 0.56} ry={(maxY - minY) * 0.52} fill="url(#campus-ground)" />
      {/* Paint lawns first on the reflowed map, then streets, then buildings.
          Otherwise every doorstep/house-street connection is buried by a pad. */}
      {portrait && <g data-campus-lawns>
        {ordered.map((b) => <polygon key={b.id} points={pts(groundCorners(b))}
          fill={b.kind === "cafe" ? "#3a3550" : "#20382e"} stroke="#2c4a3c" strokeWidth={1} />)}
      </g>}
      {portrait && <g data-campus-road-edges fill="none" stroke="#8293a8" strokeLinecap="round" strokeLinejoin="round">
        {paths.map((p) => <path key={p.id} d={p.d} strokeWidth={18} />)}
      </g>}
      <g data-campus-roads fill="none" stroke={portrait ? "#40536c" : "#2f3c52"} strokeLinecap="round" strokeLinejoin="round">
        {paths.map((p) => <path key={p.id} d={p.d} strokeWidth={portrait ? 14 : 9} opacity={portrait ? 1 : 0.9} />)}
      </g>
      <g fill="none" stroke={portrait ? "#a2b1c2" : "#45546d"} strokeLinecap="round" strokeDasharray={portrait ? "4 9" : "2 7"}>
        {paths.map((p) => <path key={p.id} d={p.d} strokeWidth={1.5} />)}
      </g>
      {/* The HTML sign is the keyboard/accessible control for this same action.
          Painted faces also respond to taps; ground and paths remain pannable. */}
      {ordered.map((b) => (
        <g key={b.id} ref={(el) => buildingRef(b.id, el)} data-campus-building={b.id}
          className="campus-building" onClick={() => onActivate(b.id)}>
          <BuildingShape b={b} look={looks[b.id] ?? { occupied: false }} ground={!portrait} />
        </g>
      ))}
    </svg>
  );
});
