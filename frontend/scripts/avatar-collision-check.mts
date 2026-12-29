/**
 * avatar-collision-check: play avatar animation clips headlessly on a VRM and
 * flag frames where a limb passes through the body (TASK-3629).
 *
 * Usage:
 *   pnpm exec tsx scripts/avatar-collision-check.mts --model <file.vrm> (--motion <motion.json> | --idles <pack.json>)
 *       [--clip NAME]... [--tol-cm 2.5] [--json]
 *
 *   --model    the VRM the clips play on (the body surface comes from its mesh)
 *   --motion   a creature motion file (models/motion/*.json), built the way the viewer builds it
 *   --idles    a private idle pack, or a model's adapter with its library in the same folder
 *              (private-idles/<Model>.json). Without --live its raw data is checked, before the
 *              viewer's arm clearance; use --live for what the viewer shows
 *   --clip     check only this clip (repeatable; idle packs accept "01" or "pidle-01")
 *   --tol-cm   how deep a limb may sink into the body before a clip fails (default 2.5 cm; fingertips
 *              resting on a thigh sink about 2)
 *   --live S   instead of clips one by one, run the viewer's own motion controller for S
 *              seconds of idle and S of talking, then every gesture once, and report by
 *              what was playing (includes arm clearance, layering and the idle pack; each pack clip
 *              is also held on its own, timed from its start). This is the QC answer.
 *   --retargeted  treat the motion file as the shared humanoid one (implied for creature-humanoid.json, as the viewer does; a creature with its own file and a pack is not)
 *   --fix OUT  idle packs only: swing each upper arm away from whatever it hits, just enough
 *              and eased in and out, and write the corrected pack to OUT (then re-check OUT)
 *   --wear N   also check against this piece of clothing (mesh name): where it covers a part of the
 *              body, limbs must stay out of the clothing's surface, and sleeves count as part of the arm
 *   --seed N   --live: seed for the controller's random variation (default fixed; try a few)
 *   --hair     --live: run the model's hair physics (extras.bawthubPhysics) as the viewer does and
 *              check hair strands against the arms and torso instead of limbs against the body
 *   --json     machine-readable output
 *
 * Exit 0 when every clip passes, 1 when any collides, 2 on bad usage.
 *
 * How it measures: the model's body mesh (the skinned mesh covering the most
 * of the skeleton; clothing only with --wear) is split by bone. Each target part
 * (hips, spine, chest, neck, head, thighs, shins, the other arm) gets a map of
 * its own surface: distance from the bone axis per height and direction. At
 * every frame, sample vertices of the arms, hands and legs ride their bones,
 * and any that sit inside another part's surface are candidates. The deepest
 * candidate frames are then checked exactly: skinned vertices against the
 * target's skinned triangles. What the rest pose already has (inner thighs)
 * is subtracted per vertex.
 */
import fs from "node:fs";
import path from "node:path";

const g = globalThis as Record<string, unknown>;
g.self = globalThis;
g.window = globalThis;
// App modules reached through the motion controller subscribe to window events on import; Node's global has none.
const events = new EventTarget();
for (const m of ["addEventListener", "removeEventListener", "dispatchEvent"] as const) g[m] = events[m].bind(events);
g.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
// GLTFLoader and three-vrm resolve their own `three` entry; the duplicate warning is harmless here.
const warn = console.warn;
console.warn = (...a: unknown[]) => { if (!String(a[0]).includes("Multiple instances of Three.js")) warn(...a); };

const THREE = await import("three");
const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
const { configureModelReader } = await import("../src/app/avatar/loaderSetup.ts");
const { buildClips, isVrm0 } = await import("../src/app/avatar/creature/motionData.ts");
const { decodeIdles } = await import("../src/app/avatar/creature/privateIdles.ts");
const { adaptIdles, readIdleAdapter } = await import("../src/app/avatar/creature/idleAdapter.ts");
type VRM = import("@pixiv/three-vrm").VRM;
type BoneName = import("@pixiv/three-vrm").VRMHumanBoneName;
type Object3D = import("three").Object3D;
type Vector3 = import("three").Vector3;

const USAGE = fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(4, 32).map((l) => l.replace(/^ \* ?/, "")).join("\n");

function usage(msg: string): never {
  console.error(`avatar-collision-check: ${msg}\n\n${USAGE}`);
  process.exit(2);
}

/** An idle pack, or a model's adapter over the library next to it, as the viewer fits it to this model. */
function readIdles(file: string, vrm: VRM, origin: Vector3) {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const adapter = readIdleAdapter(raw);
  const base = decodeIdles(adapter ? JSON.parse(fs.readFileSync(path.join(path.dirname(file), `${adapter.base}.json`), "utf8")) : raw);
  const pack = base && adapter ? adaptIdles(base, adapter, vrm, origin) : base;
  return pack ?? usage(`${file} is not a valid idle pack or adapter`);
}

function parseArgs(argv: string[]) {
  const o = { model: "", motion: "", idles: "", clips: [] as string[], tol: 2.5, json: false, live: 0, retargeted: false, fix: "", seed: 0x2f6e2b1, hair: false, wear: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { const v = argv[++i]; if (v === undefined) usage(`${a} needs a value`); return v; };
    if (a === "-h" || a === "--help") { console.log(USAGE); process.exit(0); }
    else if (a === "--model") o.model = next();
    else if (a === "--motion") o.motion = next();
    else if (a === "--idles") o.idles = next();
    else if (a === "--clip") o.clips.push(next());
    else if (a === "--tol-cm") o.tol = Number(next());
    else if (a === "--json") o.json = true;
    else if (a === "--live") o.live = Number(next());
    else if (a === "--retargeted") o.retargeted = true;
    else if (a === "--seed") o.seed = Number(next()) | 0;
    else if (a === "--fix") o.fix = next();
    else if (a === "--wear") o.wear = next();
    else if (a === "--hair") o.hair = true;
    else usage(`unknown argument ${a}`);
  }
  if (!o.model || (!o.motion && !o.idles) || !Number.isFinite(o.tol)) usage("need --model and --motion or --idles");
  if (o.live && !o.motion) usage("--live needs --motion");
  if (o.hair && !o.live) usage("--hair needs --live");
  if (o.fix && (!o.idles || o.live)) usage("--fix works on an idle pack (--idles), not with --live");
  return o;
}

// ── Body parts ────────────────────────────────────────────────────────────
/** Parts by humanoid bone; fingers, eyes and toes fold into their parent part. */
function partOf(bone: string): string | null {
  if (["hips", "spine", "chest", "upperChest", "neck", "head"].includes(bone)) return bone;
  if (bone.endsWith("Eye") || bone === "jaw") return "head";
  const m = /^(left|right)(.*)$/.exec(bone);
  if (!m) return null;
  const [, side, rest] = m;
  if (["UpperArm", "LowerArm", "Hand", "UpperLeg", "LowerLeg", "Foot"].includes(rest)) return side + rest;
  if (/^(Thumb|Index|Middle|Ring|Little)/.test(rest)) return `${side}Hand`;
  if (rest === "Toes") return `${side}Foot`;
  if (rest === "Shoulder") return "shoulder"; // part of neither the torso surface nor an arm
  return null;
}
const SIDES = ["left", "right"] as const;
const other = (s: string) => (s === "left" ? "right" : "left");

/** Pairs [moving part, body part it must not enter]. */
function pairList(): [string, string][] {
  const out: [string, string][] = [];
  const torso = ["hips", "spine", "chest", "upperChest", "neck", "head"];
  for (const s of SIDES) {
    for (const src of [`${s}UpperArm`, `${s}LowerArm`, `${s}Hand`]) {
      // The upper arm against the chest is the armpit, which skinning always squashes.
      for (const t of torso) if (!(src.endsWith("UpperArm") && (t === "chest" || t === "upperChest"))) out.push([src, t]);
      for (const leg of [`${s}UpperLeg`, `${other(s)}UpperLeg`]) out.push([src, leg]);
      if (s === "left") for (const t of ["rightUpperArm", "rightLowerArm"]) out.push([src, t]);
      else for (const t of ["leftUpperArm", "leftLowerArm"]) out.push([src, t]);
    }
    if (s === "left") for (const src of ["leftUpperLeg", "leftLowerLeg"]) for (const t of ["rightUpperLeg", "rightLowerLeg"]) out.push([src, t]);
  }
  return out;
}

const T_BINS = 12;
const A_BINS = 16;

/** A part's surface in its bone's frame: distance from the axis per height and direction. */
interface Surface {
  node: Object3D;
  axis: Vector3; // unit, bone-local
  len: number;
  u: Vector3; // perpendicular basis
  w: Vector3;
  r: Float32Array; // T_BINS × A_BINS, NaN = no surface there
}

interface Probe { node: Object3D; local: Vector3 }
/** One skinned mesh: each vertex's part and every triangle (all its primitives). */
interface Layer { mesh: import("three").SkinnedMesh; vertexPart: (string | null)[]; indices: Uint32Array }
type PartVertex = { v: Vector3; node: Object3D; index: number };

class BodyModel {
  surfaces = new Map<string, Surface>();
  probes = new Map<string, Probe[]>();
  /** What each target part's surface was measured from: the body, or the clothing over it. */
  targets = new Map<string, Layer>();
  /** Where each probe comes from, for the exact check. */
  probeIndex = new Map<string, { layer: Layer; index: number }[]>();
  constructor(private readonly vrm: VRM, private readonly wear = "") {}

  build(): void {
    const vrm = this.vrm;
    vrm.humanoid.resetNormalizedPose();
    vrm.humanoid.update();
    vrm.scene.updateMatrixWorld(true);
    const human = new Map<Object3D, string>();
    for (const [name, b] of Object.entries(vrm.humanoid.humanBones)) if (b?.node) human.set(b.node, name);
    /** The nearest humanoid bone node at or above a skin joint. */
    const humanAbove = new Map<Object3D, Object3D | null>();
    const up = (n: Object3D): Object3D | null => {
      if (humanAbove.has(n)) return humanAbove.get(n)!;
      let r: Object3D | null = null;
      for (let x: Object3D | null = n; x; x = x.parent) if (human.has(x)) { r = x; break; }
      humanAbove.set(n, r);
      return r;
    };

    // The body: the skinned vertex set whose vertices reach the most parts.
    // A glTF mesh's primitives (one per material) share one vertex set, so
    // their triangles are pooled.
    const groups = new Map<unknown, import("three").SkinnedMesh[]>();
    vrm.scene.traverse((o) => {
      const mesh = o as import("three").SkinnedMesh;
      if (!mesh.isSkinnedMesh) return;
      const key = mesh.geometry.getAttribute("position")?.array ?? mesh.geometry.uuid;
      const list = groups.get(key);
      if (list) list.push(mesh); else groups.set(key, [mesh]);
    });
    let body: { mesh: import("three").SkinnedMesh; parts: number; count: number } | null = null;
    for (const [, [mesh]] of groups) {
      const { si, sw, count } = attrs(mesh);
      if (!si) return;
      const parts = new Set<string>();
      for (let i = 0; i < count; i += 7) {
        const n = up(mesh.skeleton.bones[dominant(si, sw!, i)]);
        const p = n && partOf(human.get(n)!);
        if (p) parts.add(p);
      }
      if (!body || parts.size > body.parts || (parts.size === body.parts && count > body.count)) body = { mesh, parts: parts.size, count };
    }
    if (!body) throw new Error("no skinned body mesh");
    /** A mesh's triangles, and its vertices per part, in bind (rest) world space, with their dominant node. */
    const read = (list: import("three").SkinnedMesh[]) => {
      const mesh = list[0];
      const { pos, si, sw, count } = attrs(mesh);
      const tri: number[] = [];
      for (const m of list) {
        const idx = m.geometry.getIndex();
        if (idx) for (let i = 0; i < idx.count; i++) tri.push(idx.getX(i));
        else for (let i = 0; i < count; i++) tri.push(i);
      }
      const layer: Layer = { mesh, vertexPart: new Array(count).fill(null), indices: Uint32Array.from(tri) };
      const byPart = new Map<string, PartVertex[]>();
      for (let i = 0; i < count; i++) {
        const joint = mesh.skeleton.bones[dominant(si!, sw!, i)];
        const n = up(joint);
        const p = n && partOf(human.get(n)!);
        if (!p || !joint) continue;
        layer.vertexPart[i] = p;
        const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
        let list = byPart.get(p);
        if (!list) byPart.set(p, (list = []));
        list.push({ v, node: joint, index: i });
      }
      return { layer, byPart };
    };
    const bodyMesh = (body as { mesh: import("three").SkinnedMesh }).mesh;
    const skin = read(groups.get(bodyMesh.geometry.getAttribute("position")?.array ?? bodyMesh.geometry.uuid)!);
    // GLTFLoader names a mesh's primitives after it, under a group with its name.
    const worn = this.wear ? [...groups.values()].find(([m]) => m.name === this.wear || m.parent?.name === this.wear) : undefined;
    if (this.wear && !worn) usage(`no skinned mesh called ${this.wear}`);
    const layers = worn ? [skin, read(worn)] : [skin];

    const node = (b: string) => vrm.humanoid.getRawBoneNode(b as BoneName);
    const wpos = (o: Object3D) => o.getWorldPosition(new THREE.Vector3());
    /** Each target part's axis end, as a world point in the rest pose. */
    const axisEnd = (part: string, verts: { v: Vector3 }[]): Vector3 | null => {
      const child: Record<string, string[]> = {
        hips: ["spine"], spine: ["chest", "upperChest", "neck"], chest: ["upperChest", "neck"], upperChest: ["neck"], neck: ["head"],
      };
      const s = /^(left|right)/.exec(part)?.[1];
      const kids = child[part] ?? (s ? { UpperArm: [`${s}LowerArm`], LowerArm: [`${s}Hand`], UpperLeg: [`${s}LowerLeg`], LowerLeg: [`${s}Foot`] }[part.slice(s.length)] : undefined);
      for (const k of kids ?? []) { const n = node(k); if (n) return wpos(n); }
      // Head: through the centre of its vertices to twice that.
      const c = new THREE.Vector3();
      for (const { v } of verts) c.add(v);
      const origin = wpos(node(part)!);
      return verts.length ? c.divideScalar(verts.length).sub(origin).multiplyScalar(2).add(origin) : null;
    };

    const targets = new Set(pairList().map(([, t]) => t));
    for (const part of targets) {
      const n = node(part);
      const layer = layers.findLast((l) => (l.byPart.get(part)?.length ?? 0) >= 20);
      const verts = layer?.byPart.get(part);
      if (!n || !verts) continue;
      this.targets.set(part, layer!.layer);
      const end = axisEnd(part, verts);
      if (!end) continue;
      const inv = n.matrixWorld.clone().invert();
      const a0 = new THREE.Vector3(); // bone origin is local zero
      const a1 = end.clone().applyMatrix4(inv);
      const len = a1.distanceTo(a0);
      if (len < 1e-4) continue;
      const axis = a1.clone().normalize();
      const u = new THREE.Vector3(1, 0, 0);
      if (Math.abs(u.dot(axis)) > 0.9) u.set(0, 0, 1);
      u.sub(axis.clone().multiplyScalar(u.dot(axis))).normalize();
      const w = axis.clone().cross(u);
      const bins: number[][] = Array.from({ length: T_BINS * A_BINS }, () => []);
      const l = new THREE.Vector3();
      for (const { v } of verts) {
        l.copy(v).applyMatrix4(inv);
        const c = cyl(l, axis, u, w, len);
        if (c.t < 0 || c.t >= 1) continue;
        bins[c.bin].push(c.r);
      }
      const r = new Float32Array(T_BINS * A_BINS).fill(NaN);
      bins.forEach((b, i) => { if (b.length >= 2) { b.sort((x, y) => x - y); r[i] = b[Math.floor(b.length / 2)]; } });
      this.surfaces.set(part, { node: n, axis, len, u, w, r });
    }

    const sources = new Set(pairList().map(([s]) => s));
    for (const part of sources) {
      const probes: Probe[] = [];
      const index: { layer: Layer; index: number }[] = [];
      for (const { layer, byPart } of layers) {
        const verts = byPart.get(part);
        if (!verts?.length) continue;
        const step = Math.max(1, Math.floor(verts.length / 400));
        for (let i = 0; i < verts.length; i += step) {
          const { v, node: n } = verts[i];
          probes.push({ node: n, local: v.clone().applyMatrix4(n.matrixWorld.clone().invert()) });
          index.push({ layer, index: verts[i].index });
        }
      }
      if (!probes.length) continue;
      this.probes.set(part, probes);
      this.probeIndex.set(part, index);
    }
  }
}

function attrs(mesh: import("three").SkinnedMesh) {
  const geo = mesh.geometry;
  const pos = geo.getAttribute("position") as import("three").BufferAttribute;
  const si = geo.getAttribute("skinIndex") as import("three").BufferAttribute | undefined;
  const sw = geo.getAttribute("skinWeight") as import("three").BufferAttribute | undefined;
  return { pos, si, sw, count: pos?.count ?? 0 };
}
function dominant(si: import("three").BufferAttribute, sw: import("three").BufferAttribute, i: number): number {
  let best = 0, bw = -1;
  for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
  return best;
}
function cyl(l: Vector3, axis: Vector3, u: Vector3, w: Vector3, len: number) {
  const along = l.dot(axis);
  const t = along / len;
  const x = l.dot(u), y = l.dot(w);
  const r = Math.hypot(x, y);
  const a = Math.floor(((Math.atan2(y, x) + Math.PI) / (2 * Math.PI)) * A_BINS) % A_BINS;
  const tb = Math.min(T_BINS - 1, Math.max(0, Math.floor(t * T_BINS)));
  return { t, r, bin: tb * A_BINS + a };
}

const PAIRS = pairList();

interface Hit { pair: string; depthCm: number; time: number; frames: number }
interface ClipResult { clip: string; seconds: number; pass: boolean; worst: Hit | null; hits: Hit[] }

/** Per pair, per probe: how deep it sits inside the target right now (m, ≤0 = outside). */
function depths(body: BodyModel): Map<string, Float32Array> {
  const out = new Map<string, Float32Array>();
  const wv = new THREE.Vector3();
  const inv = new Map<Object3D, import("three").Matrix4>();
  const invOf = (n: Object3D) => { let m = inv.get(n); if (!m) inv.set(n, (m = n.matrixWorld.clone().invert())); return m; };
  for (const [src, dst] of PAIRS) {
    const probes = body.probes.get(src), s = body.surfaces.get(dst);
    if (!probes || !s) continue;
    const m = invOf(s.node);
    const d = new Float32Array(probes.length);
    probes.forEach((p, i) => {
      wv.copy(p.local).applyMatrix4(p.node.matrixWorld).applyMatrix4(m);
      const c = cyl(wv, s.axis, s.u, s.w, s.len);
      const surf = c.t >= 0 && c.t < 1 ? s.r[c.bin] : NaN;
      d[i] = Number.isNaN(surf) ? -1 : surf - c.r;
    });
    out.set(`${src}~${dst}`, d);
  }
  return out;
}

const triCache = new Map<string, Uint32Array>();
/** Triangles of the target's mesh whose three corners all belong to `part`. */
function trianglesOf(body: BodyModel, part: string): Uint32Array {
  let t = triCache.get(part);
  if (t) return t;
  const { indices: idx = new Uint32Array(), vertexPart = [] } = body.targets.get(part) ?? {};
  const out: number[] = [];
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    if (vertexPart[a] === part && vertexPart[b] === part && vertexPart[c] === part) out.push(a, b, c);
  }
  triCache.set(part, (t = Uint32Array.from(out)));
  return t;
}

/**
 * Exact check at the current pose: each sampled source vertex, skinned, against
 * the target's skinned triangles; per vertex how far it sits behind the nearest
 * surface (m, 0 = outside).
 */
function exactDepths(body: BodyModel, src: string, dst: string): Float32Array {
  const target = body.targets.get(dst);
  const tris = trianglesOf(body, dst);
  const probes = body.probeIndex.get(src) ?? [];
  const out = new Float32Array(probes.length);
  if (!target || !tris.length) return out;
  const posed = new Map<Layer, Map<number, Vector3>>();
  const at = (layer: Layer, i: number) => {
    let pos = posed.get(layer);
    if (!pos) { layer.mesh.skeleton.update(); posed.set(layer, (pos = new Map())); }
    let v = pos.get(i);
    if (!v) pos.set(i, (v = layer.mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(layer.mesh.matrixWorld)));
    return v;
  };
  const tri = new THREE.Triangle(), c = new THREE.Vector3(), n = new THREE.Vector3();
  const corners: Vector3[] = [];
  const box = new THREE.Box3();
  for (let k = 0; k < tris.length; k++) box.expandByPoint(corners[corners.push(at(target, tris[k])) - 1]);
  probes.forEach((pi, j) => {
    const p = at(pi.layer, pi.index);
    // Only a vertex inside the target's bounds can be inside the target.
    if (!box.containsPoint(p)) return;
    let bd = Infinity, behind = 0;
    for (let k = 0; k < tris.length; k += 3) {
      tri.set(corners[k], corners[k + 1], corners[k + 2]);
      tri.closestPointToPoint(p, c);
      const d = c.distanceToSquared(p);
      if (d > bd * (1 + 1e-6)) continue;
      tri.getNormal(n);
      const b = c.sub(p).dot(n);
      // Faces meeting at the nearest edge or corner tie; the one facing the vertex most squarely tells its side.
      if (d < bd * (1 - 1e-6) || Math.abs(b) > Math.abs(behind)) behind = b;
      bd = Math.min(bd, d);
    }
    out[j] = Math.max(0, behind);
  });
  return out;
}

function settle(vrm: VRM) {
  vrm.humanoid.update();
  vrm.scene.updateMatrixWorld(true);
}

/** Frames re-checked exactly per flagged pair (the deepest by the fast test). */
const EXACT_FRAMES = 4;

function checkClip(name: string, duration: number, fps: number, vrm: VRM, body: BodyModel, rest: Map<string, Float32Array>, exactRest: Map<string, Float32Array>, pose: (t: number) => void, tolCm: number): ClipResult {
  const frames = Math.max(1, Math.round(duration * fps));
  // Fast pass: rigid surface maps flag candidate frames per pair.
  const cand = new Map<string, { t: number; cm: number }[]>();
  for (let f = 0; f <= frames; f++) {
    const t = Math.min(duration, f / fps);
    pose(t);
    settle(vrm);
    for (const [key, d] of depths(body)) {
      const base = rest.get(key)!;
      let worst = 0;
      for (let i = 0; i < d.length; i++) worst = Math.max(worst, d[i] - Math.max(0, base[i]));
      const cm = worst * 100;
      if (cm <= tolCm) continue;
      let list = cand.get(key);
      if (!list) cand.set(key, (list = []));
      list.push({ t, cm });
    }
  }
  // Exact pass on the deepest candidates: skinned vertices against skinned triangles.
  const hits: Hit[] = [];
  for (const [key, list] of cand) {
    const [src, dst] = key.split("~");
    const base = exactRest.get(key) ?? exactRestFor(vrm, body, src, dst, exactRest);
    list.sort((a, b) => b.cm - a.cm);
    const picks = list.slice(0, EXACT_FRAMES);
    let hit: Hit | null = null;
    for (const { t } of picks) {
      pose(t);
      settle(vrm);
      const d = exactDepths(body, src, dst);
      let worst = 0;
      for (let i = 0; i < d.length; i++) worst = Math.max(worst, d[i] - base[i]);
      const cm = worst * 100;
      if (cm > tolCm && (!hit || cm > hit.depthCm)) hit = { pair: key, depthCm: cm, time: t, frames: list.length };
    }
    if (hit) hits.push(hit);
  }
  hits.sort((x, y) => y.depthCm - x.depthCm);
  return { clip: name, seconds: duration, pass: hits.length === 0, worst: hits[0] ?? null, hits };
}

/** A pair's exact per-vertex depths in the rest pose (what the model already has), cached. */
let restPose: (() => void) | null = null;
function exactRestFor(vrm: VRM, body: BodyModel, src: string, dst: string, cache: Map<string, Float32Array>): Float32Array {
  restPose!();
  settle(vrm);
  const d = exactDepths(body, src, dst);
  cache.set(`${src}~${dst}`, d);
  return d;
}

/** Exact depth (cm) of one pair at the current pose, beyond the rest pose. */
function exactPair(vrm: VRM, body: BodyModel, key: string, exactRest: Map<string, Float32Array>, repose: () => void): number {
  const [src, dst] = key.split("~");
  let base = exactRest.get(key);
  if (!base) {
    base = exactRestFor(vrm, body, src, dst, exactRest);
    repose();
    settle(vrm);
  }
  const d = exactDepths(body, src, dst);
  let worst = 0;
  for (let i = 0; i < d.length; i++) worst = Math.max(worst, d[i] - base[i]);
  return worst * 100;
}

// ── Hair ──────────────────────────────────────────────────────────────────
/** Body parts hair must stay outside of. */
const HAIR_TARGETS = ["hips", "spine", "chest", "upperChest", "neck", ...SIDES.flatMap((s) => [`${s}UpperArm`, `${s}LowerArm`, `${s}UpperLeg`])];
/** Sample points along each hair segment (fractions of the way to its tail). */
const HAIR_SAMPLES = [0.25, 0.5, 0.75, 1];

/**
 * The model's profile hair physics, built and stepped the way the viewer does
 * (lazily on the first frame, after the motion controller posed the body), and
 * a depth test of every hair segment against the body's part surfaces.
 */
class HairCheck {
  physics: import("../src/app/avatar/profilePhysics.ts").ProfilePhysics | null = null;
  /** Per sample point, its rest-pose depth per target (what the model already has). */
  base: Float32Array | null = null;
  constructor(
    private readonly vrm: VRM,
    private readonly profile: import("../src/app/avatar/profilePhysics.ts").PhysicsProfile,
    private readonly Physics: typeof import("../src/app/avatar/profilePhysics.ts").ProfilePhysics,
  ) {}

  /** Advance like useProfilePhysics: build on the first call, step on later ones. */
  frame(dt: number): void {
    if (!this.physics) { this.physics = new this.Physics(this.vrm, this.profile); return; }
    this.physics.update(dt);
  }

  private points(): { name: string; p: Vector3 }[] {
    const out: { name: string; p: Vector3 }[] = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (const j of this.physics!.manager.joints) {
      // Only strands with colliders; soft body parts (chains without any) aren't hair.
      if (!j.colliderGroups.length) continue;
      j.bone.getWorldPosition(a);
      if (j.child) j.child.getWorldPosition(b);
      else b.copy((j as unknown as { _initialLocalChildPosition: Vector3 })._initialLocalChildPosition).applyMatrix4(j.bone.matrixWorld);
      for (const f of HAIR_SAMPLES) out.push({ name: j.bone.name, p: a.clone().lerp(b, f) });
    }
    return out;
  }

  /** Per sample point and target, how deep it sits inside the target (m, ≤0 outside). */
  private depthTable(body: BodyModel): { names: string[]; d: Float32Array } {
    const pts = this.points();
    const d = new Float32Array(pts.length * HAIR_TARGETS.length).fill(-1);
    const l = new THREE.Vector3();
    HAIR_TARGETS.forEach((t, ti) => {
      const s = body.surfaces.get(t);
      if (!s) return;
      const inv = s.node.matrixWorld.clone().invert();
      pts.forEach(({ p }, i) => {
        l.copy(p).applyMatrix4(inv);
        const c = cyl(l, s.axis, s.u, s.w, s.len);
        const surf = c.t >= 0 && c.t < 1 ? s.r[c.bin] : NaN;
        if (!Number.isNaN(surf)) d[i * HAIR_TARGETS.length + ti] = surf - c.r;
      });
    });
    return { names: pts.map((x) => x.name), d };
  }

  /** Rest depths: the normalized rest pose with freshly built physics. Call before the live run. */
  measureRest(body: BodyModel): void {
    restPose!();
    settle(this.vrm);
    const p = new this.Physics(this.vrm, this.profile);
    const keep = this.physics;
    this.physics = p;
    this.base = this.depthTable(body).d;
    this.physics = keep;
    p.dispose();
  }

  /** The deepest hair point per target beyond its rest depth (cm), above `tolCm`. */
  hits(body: BodyModel, tolCm: number): { target: string; joint: string; cm: number }[] {
    if (!this.physics) return [];
    const { names, d } = this.depthTable(body);
    const n = HAIR_TARGETS.length;
    const out: { target: string; joint: string; cm: number }[] = [];
    HAIR_TARGETS.forEach((target, ti) => {
      let best = 0, who = "";
      for (let i = 0; i < names.length; i++) {
        const k = i * n + ti;
        const v = d[k] - Math.max(0, this.base?.[k] ?? 0);
        if (v > best) { best = v; who = names[i]; }
      }
      if (best * 100 > tolCm) out.push({ target, joint: who, cm: best * 100 });
    });
    return out;
  }
}

/**
 * Run the viewer's motion controller (CreatureMotion, with the idle pack when
 * given) through idle, talking and each gesture, and attribute each
 * penetration to what was playing.
 */
async function runLive(opt: ReturnType<typeof parseArgs>, vrm: VRM, body: BodyModel, rest: Map<string, Float32Array>, exactRest: Map<string, Float32Array>, hair: HairCheck | null = null): Promise<ClipResult[]> {
  const { CreatureMotion } = await import("../src/app/avatar/creature/CreatureMotion.ts");
  const { MotionSelector } = await import("../src/app/avatar/creature/motionSelector.ts");
  const { PrivateIdles } = await import("../src/app/avatar/creature/privateIdles.ts");
  let seed = opt.seed;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 | 0) >>> 0) / 2 ** 32;
  // The controller's own variation (weight shifts, start offsets, hold times) uses Math.random.
  Math.random = random;
  let clock = 0;
  const selector = new MotionSelector({ random, now: () => clock });
  const file = JSON.parse(fs.readFileSync(opt.motion, "utf8"));
  // The live run can't be paused to visit the rest pose, so take every pair's rest depths first.
  if (hair) hair.measureRest(body);
  else for (const [src, dst] of PAIRS) if (!exactRest.has(`${src}~${dst}`)) exactRestFor(vrm, body, src, dst, exactRest);
  vrm.humanoid.resetNormalizedPose();
  const origin = vrm.humanoid.getNormalizedBoneNode("hips")?.position.clone();
  const motion = new CreatureMotion(vrm, file, { retargeted: opt.retargeted || path.basename(opt.motion) === "creature-humanoid.json", selector });
  let pack: ReturnType<typeof decodeIdles> = null;
  let heldLabel = "", heldStart = 0;
  if (opt.idles && origin) {
    pack = readIdles(opt.idles, vrm, origin);
    motion.privateIdles = new PrivateIdles(vrm, pack, selector, origin);
  }
  const facing = isVrm0(vrm) ? -1 : 1;
  const camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 50);
  camera.position.set(0, 1.25, 3 * facing);
  camera.lookAt(0, 1.0, 0);
  camera.updateMatrixWorld(true);
  const dt = 1 / 30;
  const by = new Map<string, { label: string; seconds: number; hits: Map<string, Hit> }>();
  let speaking = false, phase = 0, recording = false;
  const step = () => {
    clock += dt;
    phase += dt;
    const open = speaking ? 0.5 + 0.5 * Math.sin(phase * 9) : 0;
    motion.update({ delta: dt, camera, speaking, open, energy: speaking ? 0.6 + 0.3 * Math.sin(phase * 0.7) : 0 });
    settle(vrm);
    hair?.frame(dt);
    if (!recording) return;
    const now = motion.nowPlaying();
    const label = heldLabel || (now ? `${now.slot}: ${now.clipId}` : "rest");
    if (opt.clips.length && !opt.clips.some((c) => label.endsWith(c) || label.endsWith(`pidle-${c}`))) return;
    let entry = by.get(label);
    if (!entry) by.set(label, (entry = { label, seconds: 0, hits: new Map() }));
    entry.seconds += dt;
    if (hair) {
      for (const h of hair.hits(body, opt.tol)) {
        const key = `hair~${h.target}`;
        const prior = entry.hits.get(key);
        const time = heldLabel ? clock - heldStart : clock;
        if (!prior) entry.hits.set(key, { pair: `${h.joint}~${h.target}`, depthCm: h.cm, time, frames: 1 });
        else { prior.frames++; if (h.cm > prior.depthCm) Object.assign(prior, { pair: `${h.joint}~${h.target}`, depthCm: h.cm, time }); }
      }
      return;
    }
    for (const [key, d] of depths(body)) {
      const base = rest.get(key)!;
      let fast = 0;
      for (let i = 0; i < d.length; i++) fast = Math.max(fast, d[i] - Math.max(0, base[i]));
      if (fast * 100 <= opt.tol) continue;
      const prior = entry.hits.get(key);
      // Exact check only where the fast test finds something new or deeper.
      if (prior && fast * 100 <= prior.depthCm) { prior.frames++; continue; }
      const cm = exactPair(vrm, body, key, exactRest, () => { throw new Error("rest depths must be ready before the live run"); });
      if (cm <= opt.tol) continue;
      if (!prior) entry.hits.set(key, { pair: key, depthCm: cm, time: heldLabel ? clock - heldStart : clock, frames: 1 });
      else { prior.frames++; if (cm > prior.depthCm) { prior.depthCm = cm; prior.time = heldLabel ? clock - heldStart : clock; } }
    }
  };
  // Settle in (the body outline is measured over the first frames), then record.
  for (let i = 0; i < 300; i++) step();
  const sil = (motion as unknown as { arms: { silhouette: { measured: boolean } | null } }).arms.silhouette;
  const relaxed = (motion as unknown as { relaxed?: boolean }).relaxed;
  console.error(`live: relaxed=${relaxed} silhouette.measured=${sil?.measured ?? "none"} after 300 settle frames`);
  recording = true;
  motion.setState("idle");
  for (let t = 0; t < opt.live; t += dt) step();
  motion.setState("talking");
  speaking = true;
  for (let t = 0; t < opt.live; t += dt) {
    // Speech comes in phrases with short pauses.
    speaking = (t % 6) < 4.8;
    step();
  }
  speaking = false;
  motion.setState("idle");
  for (let t = 0; t < 3; t += dt) step();
  for (const g of motion.clipNames) {
    let done = false;
    if (!motion.playGesture(g, () => { done = true; })) continue;
    for (let t = 0; t < 15 && !done; t += dt) step();
    for (let t = 0; t < 1.5; t += dt) step();
  }
  // Each idle-pack clip held on its own (viewers with clip review), timed from the hold.
  const idles = motion.privateIdles as unknown as { hold?: (id: string | null) => boolean; clips?: { id: string; duration: number }[] } | undefined;
  if (idles?.hold && pack) {
    for (const clip of pack.clips) {
      if (opt.clips.length && !opt.clips.some((c) => clip.id === c || clip.id === `pidle-${c}`)) continue;
      idles.hold(clip.id);
      const start = clock;
      heldLabel = `held: ${clip.id}`;
      heldStart = start;
      for (let t = 0; t < clip.duration + 1; t += dt) step();
      heldLabel = "";
      idles.hold(null);
      for (let t = 0; t < 1.5; t += dt) step();
    }
  }
  return [...by.values()].map((e) => {
    const hits = [...e.hits.values()].sort((x, y) => y.depthCm - x.depthCm);
    return { clip: e.label, seconds: e.seconds, pass: !hits.length, worst: hits[0] ?? null, hits };
  }).sort((a, b) => a.clip.localeCompare(b.clip));
}

/** How far under the tolerance a fix aims, so the corrected clip passes with room (cm). */
const FIX_MARGIN = 1;
const FIX_STEP = (1.5 * Math.PI) / 180;
const FIX_MAX = (35 * Math.PI) / 180;
/** Seconds a correction is held either side of a collision, then eased over. */
const FIX_HOLD = 0.25;
const FIX_EASE = 0.2;

/**
 * Correct an idle pack: per frame and side, turn the upper arm about the
 * shoulder, away from the part it enters, until the arm is clear; then hold
 * and ease those corrections so the arm drifts out and back instead of
 * jumping. Writes the whole pack (other clips unchanged) to `out`.
 */
function fixPack(opt: ReturnType<typeof parseArgs>, vrm: VRM, body: BodyModel, rest: Map<string, Float32Array>, exactRest: Map<string, Float32Array>): string[] {
  const raw = JSON.parse(fs.readFileSync(opt.idles, "utf8"));
  const pack = decodeIdles(raw);
  if (!pack) usage(`${opt.idles} is not a valid idle pack`);
  for (const [src, dst] of PAIRS) if (!exactRest.has(`${src}~${dst}`)) exactRestFor(vrm, body, src, dst, exactRest);
  vrm.humanoid.resetNormalizedPose();
  const nodes = pack.bones.map((b) => vrm.humanoid.getNormalizedBoneNode(b as BoneName)!);
  const hips = vrm.humanoid.getNormalizedBoneNode("hips")!;
  const origin = hips.position.clone();
  const sign = isVrm0(vrm) ? -1 : 1;
  const { stride } = pack;
  const goal = opt.tol - FIX_MARGIN;
  const changed: string[] = [];
  const want = (id: string, label: string) => !opt.clips.length || opt.clips.some((c) => c === label || c === id || `pidle-${c}` === id);
  pack.clips.forEach((c, ci) => {
    if (!want(c.id, c.label.replace(/^Idle /, ""))) return;
    const rows = c.data.length / stride;
    const d = c.data;
    const poseRow = (r: number) => {
      nodes.forEach((n, i) => {
        const a = r * stride + i * 4;
        n.quaternion.set(sign * d[a], d[a + 1], sign * d[a + 2], d[a + 3]).normalize();
      });
      for (let axis = 0; axis < 3; axis++) hips.position.setComponent(axis, origin.getComponent(axis) + (d[(r + 1) * stride - 3 + axis] * (axis === 1 ? 1 : sign)) / 32767);
    };
    let any = false;
    for (const side of SIDES) {
      const arm = pack.bones.indexOf(`${side}UpperArm`);
      if (arm < 0) continue;
      const node = nodes[arm];
      const pairs = PAIRS.filter(([src, dst]) => src.startsWith(side) && !/(Upper|Lower)Arm$/.test(dst) && !(dst.startsWith(side === "left" ? "right" : "left") && dst.endsWith("Arm")))
        .map(([src, dst]) => `${src}~${dst}`);
      // Per row, the correction as a rotation vector in the upper arm's parent frame.
      const vec = Array.from({ length: rows }, () => new THREE.Vector3());
      const worstOf = (): { cm: number; key: string } => {
        let cm = 0, key = "";
        const fast = depths(body);
        for (const k of pairs) {
          const f = fast.get(k), base = rest.get(k);
          if (!f || !base) continue;
          let m = 0;
          for (let i = 0; i < f.length; i++) m = Math.max(m, f[i] - Math.max(0, base[i]));
          if (m * 100 <= goal) continue;
          const e = exactPair(vrm, body, k, exactRest, () => { throw new Error("rest depths missing"); });
          if (e > cm) { cm = e; key = k; }
        }
        return { cm, key };
      };
      const shoulder = new THREE.Vector3(), hand = new THREE.Vector3(), axisPt = new THREE.Vector3(), out = new THREE.Vector3(), turn = new THREE.Vector3();
      const parentQ = new THREE.Quaternion(), R = new THREE.Quaternion(), local = new THREE.Quaternion();
      for (let r = 0; r < rows; r++) {
        poseRow(r);
        settle(vrm);
        let w = worstOf();
        if (w.cm <= goal) continue;
        const original = node.quaternion.clone();
        let total = 0;
        while (w.cm > goal && total < FIX_MAX) {
          const dst = w.key.split("~")[1];
          const s = body.surfaces.get(dst)!;
          vrm.humanoid.getRawBoneNode(`${side}UpperArm` as BoneName)!.getWorldPosition(shoulder);
          vrm.humanoid.getRawBoneNode(`${side}Hand` as BoneName)!.getWorldPosition(hand);
          // Away from the target's axis, at the hand.
          const a0 = s.node.getWorldPosition(new THREE.Vector3());
          const a1 = s.axis.clone().multiplyScalar(s.len).applyMatrix4(s.node.matrixWorld);
          new THREE.Line3(a0, a1).closestPointToPoint(hand, true, axisPt);
          out.copy(hand).sub(axisPt).normalize();
          turn.copy(hand).sub(shoulder).cross(out).normalize();
          if (turn.lengthSq() < 0.5) break;
          node.parent!.getWorldQuaternion(parentQ);
          R.setFromAxisAngle(turn, FIX_STEP);
          // local' = P⁻¹ · R · P · local
          local.copy(parentQ).invert().multiply(R).multiply(parentQ).multiply(node.quaternion);
          node.quaternion.copy(local);
          total += FIX_STEP;
          settle(vrm);
          w = worstOf();
        }
        const C = node.quaternion.clone().multiply(original.clone().invert());
        if (C.w < 0) C.set(-C.x, -C.y, -C.z, -C.w);
        const angle = 2 * Math.acos(Math.min(1, C.w));
        const sn = Math.sqrt(1 - C.w * C.w);
        if (sn > 1e-6) vec[r].set(C.x / sn, C.y / sn, C.z / sn).multiplyScalar(angle);
        node.quaternion.copy(original);
      }
      if (vec.every((v) => v.lengthSq() === 0)) continue;
      any = true;
      // Hold: each row takes the largest correction within FIX_HOLD; then ease (Gaussian).
      const fps = (rows - 1) / c.duration;
      const hold = Math.round(FIX_HOLD * fps), sigma = Math.max(1, FIX_EASE * fps);
      const held = vec.map((_, r) => {
        let best = vec[r];
        for (let k = Math.max(0, r - hold); k <= Math.min(rows - 1, r + hold); k++) if (vec[k].lengthSq() > best.lengthSq()) best = vec[k];
        return best.clone();
      });
      const span = Math.ceil(sigma * 3);
      const eased = held.map((_, r) => {
        const acc = new THREE.Vector3();
        let wsum = 0;
        for (let k = r - span; k <= r + span; k++) {
          const kk = Math.min(rows - 1, Math.max(0, k));
          const wt = Math.exp(-((k - r) ** 2) / (2 * sigma * sigma));
          acc.addScaledVector(held[kk], wt);
          wsum += wt;
        }
        // Never ease below what the row itself needed.
        const v = acc.divideScalar(wsum);
        return v.length() < vec[r].length() ? vec[r].clone() : v;
      });
      for (let r = 0; r < rows; r++) {
        const v = eased[r];
        const angle = v.length();
        if (angle < 1e-5) continue;
        const C = new THREE.Quaternion().setFromAxisAngle(v.clone().divideScalar(angle), angle);
        const a = r * stride + arm * 4;
        const q = new THREE.Quaternion(sign * d[a], d[a + 1], sign * d[a + 2], d[a + 3]).normalize().premultiply(C);
        if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        d[a] = Math.round(sign * q.x * 32767);
        d[a + 1] = Math.round(q.y * 32767);
        d[a + 2] = Math.round(sign * q.z * 32767);
        d[a + 3] = Math.round(q.w * 32767);
      }
    }
    if (!any) return;
    changed.push(c.id);
    // Hemisphere continuity is not required by the player (it slerps per pair), only the norm.
    raw.clips[ci].samples = Buffer.from(d.buffer, d.byteOffset, d.byteLength).toString("base64");
  });
  fs.writeFileSync(opt.fix, JSON.stringify(raw));
  return changed;
}

async function loadVrm(file: string): Promise<{ vrm: VRM; json: unknown }> {
  const buf = fs.readFileSync(file);
  const loader = new GLTFLoader();
  configureModelReader(loader);
  const quiet = console.warn;
  console.warn = () => {};
  try {
    const gltf = await loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, "");
    const vrm = gltf.userData.vrm as VRM | undefined;
    if (!vrm) throw new Error(`${file} is not a VRM`);
    return { vrm, json: gltf.parser.json };
  } finally { console.warn = quiet; }
}

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  const { vrm, json } = await loadVrm(opt.model);
  const body = new BodyModel(vrm, opt.wear);
  body.build();
  vrm.humanoid.resetNormalizedPose();
  settle(vrm);
  const rest = depths(body);
  const exactRest = new Map<string, Float32Array>();
  // Rest for the exact check: the normalized rest pose, hips at their origin.
  const hipsNode = vrm.humanoid.getNormalizedBoneNode("hips");
  const hipsOrigin = hipsNode?.position.clone();
  restPose = () => { vrm.humanoid.resetNormalizedPose(); if (hipsNode && hipsOrigin) hipsNode.position.copy(hipsOrigin); };
  const want = (label: string, id: string) => !opt.clips.length || opt.clips.some((c) => c === label || c === id || `pidle-${c}` === id);
  const results: ClipResult[] = [];

  if (opt.fix) {
    const changed = fixPack(opt, vrm, body, rest, exactRest);
    console.log(`wrote ${opt.fix}: ${changed.length ? `corrected ${changed.join(", ")}` : "nothing needed correcting"}`);
    console.log(`re-check: --model ${opt.model} --idles ${opt.fix}`);
    process.exit(0);
  }
  let hair: HairCheck | null = null;
  if (opt.hair) {
    const { ProfilePhysics, readPhysicsProfile } = await import("../src/app/avatar/profilePhysics.ts");
    const profile = readPhysicsProfile(json);
    if (!profile) usage(`${opt.model} has no hair physics profile (extras.bawthubPhysics)`);
    hair = new HairCheck(vrm, profile, ProfilePhysics);
  }
  if (opt.live) results.push(...await runLive(opt, vrm, body, rest, exactRest, hair));
  else if (opt.motion) {
    const file = JSON.parse(fs.readFileSync(opt.motion, "utf8"));
    const mixer = new THREE.AnimationMixer(vrm.scene);
    for (const [name, { clip, duration }] of buildClips(file, vrm)) {
      if (!want(name, name)) continue;
      vrm.humanoid.resetNormalizedPose();
      const action = mixer.clipAction(clip);
      action.reset().play();
      results.push(checkClip(name, duration, file.fps, vrm, body, rest, exactRest, (t) => { action.time = t; mixer.update(0); }, opt.tol));
      action.stop();
      mixer.uncacheAction(clip);
    }
  }
  if (opt.idles && !opt.live) {
    vrm.humanoid.resetNormalizedPose();
    const pack = readIdles(opt.idles, vrm, vrm.humanoid.getNormalizedBoneNode("hips")!.position);
    const nodes = pack.bones.map((b) => vrm.humanoid.getNormalizedBoneNode(b as BoneName));
    if (nodes.some((n) => !n)) usage("the idle pack's bones don't match this model");
    vrm.humanoid.resetNormalizedPose();
    const hips = vrm.humanoid.getNormalizedBoneNode("hips")!;
    const origin = hips.position.clone();
    const sign = isVrm0(vrm) ? -1 : 1;
    const { stride } = pack;
    const q = new THREE.Quaternion(), q2 = new THREE.Quaternion();
    for (const c of pack.clips) {
      if (!want(c.label.replace(/^Idle /, ""), c.id)) continue;
      const rows = c.data.length / stride;
      const d = c.data;
      // Mirrors PrivateIdles.sample/offset.
      results.push(checkClip(c.id, c.duration, (rows - 1) / c.duration, vrm, body, rest, exactRest, (t) => {
        const frame = (Math.min(t, c.duration) / c.duration) * (rows - 1);
        const row = Math.floor(frame), k = frame - row, nrow = Math.min(row + 1, rows - 1);
        nodes.forEach((n, i) => {
          const a = row * stride + i * 4, b = nrow * stride + i * 4;
          q.set(sign * d[a], d[a + 1], sign * d[a + 2], d[a + 3]).normalize();
          q2.set(sign * d[b], d[b + 1], sign * d[b + 2], d[b + 3]).normalize();
          n!.quaternion.copy(q.slerp(q2, k));
        });
        for (let axis = 0; axis < 3; axis++) {
          const a = (row + 1) * stride - 3 + axis, b = (nrow + 1) * stride - 3 + axis;
          const off = (THREE.MathUtils.lerp(d[a], d[b], k) * (axis === 1 ? 1 : sign)) / 32767;
          hips.position.setComponent(axis, origin.getComponent(axis) + off);
        }
      }, opt.tol));
    }
  }
  if (!results.length) usage("no clip matched");

  const failed = results.filter((r) => !r.pass);
  if (opt.json) {
    console.log(JSON.stringify({ model: path.basename(opt.model), tolCm: opt.tol, results }, null, 2));
  } else {
    console.log(`${path.basename(opt.model)}: ${results.length} clips, tolerance ${opt.tol} cm`);
    for (const r of results) {
      if (r.pass) { console.log(`  PASS  ${r.clip}`); continue; }
      const w = r.worst!;
      const more = r.hits.length > 1 ? ` (+${r.hits.length - 1}: ${r.hits.slice(1, 4).map((h) => `${h.pair} ${h.depthCm.toFixed(1)}`).join(", ")})` : "";
      console.log(`  FAIL  ${r.clip}  ${w.pair} ${w.depthCm.toFixed(1)} cm at ${w.time.toFixed(2)} s (verified peak), ~${w.frames} frames flagged by the fast pass (estimate, not contiguous)${more}`);
    }
    console.log(failed.length ? `${failed.length} of ${results.length} clips collide` : "all clips pass");
  }
  process.exit(failed.length ? 1 : 0);
}

await main();
