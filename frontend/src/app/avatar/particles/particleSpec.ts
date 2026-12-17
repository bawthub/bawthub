// ─── Imported particle emitters ─────────────────────────────────────────────
// A model can carry a root glTF `extras.bawthubParticles` block, written by
// frontend/scripts/vrchat-particles.mjs from the avatar's Unity particle
// systems (hand fire, sparks). It is BawtHub metadata, not VRM. Each emitter
// sits on a glTF node; it emits while that node and every ancestor are
// visible, so the menu's show/hide actions turn it on and off. Menu entries
// that recolour it arrive as "particle" control actions.

export type Range = [number, number];
export type Curve = [number, number][];
export type RGBA = [number, number, number, number];

export interface EmitterShape {
  type: "sphere" | "hemisphere" | "cone" | "box" | "circle" | "point";
  radius: number;
  radiusThickness: number;
  /** Cone half-angle, degrees */
  angle: number;
  /** Arc around the axis, degrees */
  arc: number;
  box: [number, number, number];
  /** Column-major 4x4: canonical Unity shape space -> the node's local space */
  matrix: number[];
}

export interface EmitterSpec {
  id: string;
  node: number;
  /** Nodes whose authored GameObject was inactive (shown only when a control turns them on) */
  gates: { node: number; active: boolean }[];
  duration: number;
  looping: boolean;
  delay: number;
  prewarm: boolean;
  /** Particles stay where they were born when the emitter moves */
  world: boolean;
  lifetime: Range;
  speed: Range;
  size: Range;
  rotation: Range;
  gravity: Range;
  /** Random between min and max; no min = one colour (max) */
  startColor: { min?: RGBA; max: RGBA };
  maxParticles: number;
  rate: number;
  rateOverDistance: number;
  shape: EmitterShape;
  sizeOverLife?: Curve;
  colorOverLife?: { color: [number, number, number, number][]; alpha: Curve };
  spin?: Range;
  noise?: { strength: number; frequency: number; scroll: number };
  sheet?: { tilesX: number; tilesY: number; frames: Curve; startFrame: number; cycles: number };
  hidden?: boolean;
  render: {
    mode: "billboard" | "stretch";
    blend: "additive" | "alpha";
    tint: RGBA;
    /** glTF texture index, or none for a soft round dot */
    texture?: number;
    lengthScale: number;
    velocityScale: number;
  };
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const range = (v: unknown): v is Range => Array.isArray(v) && v.length === 2 && v.every(num);
const rgba = (v: unknown): v is RGBA => Array.isArray(v) && v.length === 4 && v.every(num);
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const curve = (v: unknown): v is Curve => Array.isArray(v) && v.length > 0 && v.every((k) => Array.isArray(k) && k.length === 2 && k.every(num));

const SHAPES = new Set(["sphere", "hemisphere", "cone", "box", "circle", "point"]);

function readEmitter(r: Record<string, unknown>, nodeCount: number): EmitterSpec | null {
  const inNode = (n: unknown) => num(n) && Number.isInteger(n) && n >= 0 && n < nodeCount;
  if (typeof r.id !== "string" || !r.id || !inNode(r.node)) return null;
  if (!Array.isArray(r.gates) || !r.gates.every((g) => g && inNode((g as Record<string, unknown>).node) && typeof (g as Record<string, unknown>).active === "boolean")) return null;
  for (const k of ["lifetime", "speed", "size", "rotation", "gravity"]) if (!range(r[k])) return null;
  for (const k of ["duration", "delay", "maxParticles", "rate", "rateOverDistance"]) if (!num(r[k])) return null;
  const sc = r.startColor as Record<string, unknown> | undefined;
  if (!obj(sc) || (sc.min !== undefined && !rgba(sc.min)) || !rgba(sc.max)) return null;
  const s = r.shape as Record<string, unknown> | undefined;
  if (!obj(s) || !SHAPES.has(s.type as string) || !num(s.radius) || !num(s.radiusThickness) || !num(s.angle) || !num(s.arc)) return null;
  if (!Array.isArray(s.matrix) || s.matrix.length !== 16 || !s.matrix.every(num) || !Array.isArray(s.box) || s.box.length !== 3 || !s.box.every(num)) return null;
  const rd = r.render as Record<string, unknown> | undefined;
  if (!obj(rd) || (rd.mode !== "billboard" && rd.mode !== "stretch") || (rd.blend !== "additive" && rd.blend !== "alpha") || !rgba(rd.tint)) return null;
  if (!num(rd.lengthScale) || !num(rd.velocityScale) || (rd.texture != null && !(num(rd.texture) && rd.texture >= 0))) return null;
  if (r.sizeOverLife !== undefined && !curve(r.sizeOverLife)) return null;
  if (r.spin !== undefined && !range(r.spin)) return null;
  const col = r.colorOverLife as Record<string, unknown> | undefined;
  if (col !== undefined && (!obj(col) || !Array.isArray(col.color) || !col.color.length || !col.color.every((k) => Array.isArray(k) && k.length === 4 && k.every(num)) || !curve(col.alpha))) return null;
  const nz = r.noise as Record<string, unknown> | undefined;
  if (nz !== undefined && (!obj(nz) || !num(nz.strength) || !num(nz.frequency) || !num(nz.scroll))) return null;
  const sh = r.sheet as Record<string, unknown> | undefined;
  if (sh !== undefined && (!obj(sh) || !num(sh.tilesX) || !num(sh.tilesY) || sh.tilesX < 1 || sh.tilesY < 1 || !curve(sh.frames) || !num(sh.startFrame) || !num(sh.cycles))) return null;
  return {
    id: r.id, node: r.node as number, gates: r.gates as EmitterSpec["gates"],
    duration: r.duration as number, looping: r.looping !== false, delay: r.delay as number, prewarm: r.prewarm === true, world: r.world !== false,
    lifetime: r.lifetime as Range, speed: r.speed as Range, size: r.size as Range, rotation: r.rotation as Range, gravity: r.gravity as Range,
    startColor: { ...(sc.min !== undefined ? { min: sc.min as RGBA } : {}), max: sc.max as RGBA },
    maxParticles: Math.max(1, Math.min(2000, Math.round(r.maxParticles as number))),
    rate: Math.max(0, r.rate as number), rateOverDistance: Math.max(0, r.rateOverDistance as number),
    shape: s as unknown as EmitterShape,
    ...(r.sizeOverLife ? { sizeOverLife: r.sizeOverLife as Curve } : {}),
    ...(col ? { colorOverLife: col as unknown as EmitterSpec["colorOverLife"] } : {}),
    ...(r.spin ? { spin: r.spin as Range } : {}),
    ...(nz ? { noise: nz as unknown as EmitterSpec["noise"] } : {}),
    ...(sh ? { sheet: { ...(sh as unknown as NonNullable<EmitterSpec["sheet"]>), tilesX: Math.round(sh.tilesX as number), tilesY: Math.round(sh.tilesY as number) } } : {}),
    ...(r.hidden === true ? { hidden: true } : {}),
    render: {
      mode: rd.mode, blend: rd.blend, tint: rd.tint as RGBA, lengthScale: rd.lengthScale as number, velocityScale: rd.velocityScale as number,
      ...(num(rd.texture) ? { texture: rd.texture } : {}),
    },
  };
}

/** Read and validate the block; any malformed emitter disables particles for
 *  the model rather than drawing something half-described. */
export function readParticlesSpec(json: unknown): EmitterSpec[] | null {
  const j = json as { extras?: { bawthubParticles?: unknown }; nodes?: unknown[] } | null;
  const raw = j?.extras?.bawthubParticles as Record<string, unknown> | undefined;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.emitters)) return null;
  const nodeCount = Array.isArray(j?.nodes) ? j!.nodes!.length : 0;
  const out: EmitterSpec[] = [];
  const ids = new Set<string>();
  for (const e of raw.emitters) {
    const x = e && typeof e === "object" ? readEmitter(e as Record<string, unknown>, nodeCount) : null;
    if (!x || ids.has(x.id)) return null;
    ids.add(x.id);
    out.push(x);
  }
  return out.length ? out : null;
}

/** Linear interpolation over a [t, v] curve. */
export function sampleCurve(c: Curve, t: number): number {
  if (t <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) {
    if (t > c[i][0]) continue;
    const [t0, v0] = c[i - 1], [t1, v1] = c[i];
    return t1 === t0 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return c[c.length - 1][1];
}

/** Start colour of an emitter after "particle" control actions: props
 *  "startColor.min.<0-3>" / "startColor.max.<0-3>". */
export function applyColorActions(spec: EmitterSpec, actions: { emitter: string; prop: string; value: number }[]): { min: RGBA; max: RGBA } {
  const two = spec.startColor.min !== undefined;
  const min = [...(spec.startColor.min ?? spec.startColor.max)] as RGBA, max = [...spec.startColor.max] as RGBA;
  for (const a of actions) {
    if (a.emitter !== spec.id) continue;
    const m = /^startColor\.(min|max)\.([0-3])$/.exec(a.prop);
    if (!m) continue;
    (m[1] === "min" ? min : max)[Number(m[2])] = a.value;
  }
  return { min: two ? min : max, max };
}
