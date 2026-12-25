import * as THREE from "three";

/** What the silhouette is measured against, in the humanoid root's frame. */
export interface SilhouetteFrame {
  /** World → humanoid-root-local. */
  toLocal: THREE.Matrix4;
  lx: number;
  rx: number;
  hipWidth: number;
}

interface MeshPrep {
  mesh: THREE.SkinnedMesh;
  /** Vertices skinned mostly to the torso, hips or legs. */
  verts: Uint32Array;
  /** Material slot per entry of `verts`. */
  slot: Uint16Array;
  /** Morph targets that move any of those vertices (visemes, blinks etc. don't). */
  morphs: number[];
}

/** A vertex of a visible mesh. */
export interface SkinVertex { mesh: THREE.SkinnedMesh; index: number }

/** Heights cover long legs over narrow hips up to the ribs (64 stopped at the belt). */
const BINS = 96;
const DEPTH = 40;
interface Outline {
  left: Float32Array;
  right: Float32Array;
  bin: number;
  slices: { left: Float32Array; right: Float32Array };
  /** The vertex behind each entry of `slices`. */
  outer: { left: (SkinVertex | undefined)[]; right: (SkinVertex | undefined)[] };
}
/** A morph matters once it moves a body vertex this far (model units, ~m). */
const MORPH_EPS = 0.003;
const CHECK_EVERY = 64;
const FIRST_FACTOR = 6;
const PREP_CHUNK = 2048;
/** Scan interleave: pass k visits every STRIDE-th vertex starting at k. */
const STRIDE = 16;
/**
 * Work clock (TASK-3629): the budget is counted in estimated work, not wall
 * time, so the outline completes on the same frame (and so from the same pose)
 * on every device and every run. Estimated ms per scanned vertex, and per
 * PREP_CHUNK step of preparation or shape-key search.
 */
const SCAN_STEP_MS = 0.0004;
const PREP_STEP_MS = 0.1;

const materials = (m: THREE.Mesh) => (Array.isArray(m.material) ? m.material : [m.material]);
const materialShown = (mat: THREE.Material | undefined) => !!mat && mat.visible && !(mat.transparent && mat.opacity < 0.02);
const shown = (o: THREE.Object3D) => {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
};

/**
 * Widest point of the visible torso, hips, legs and clothing on each side, per
 * height band, as × hip width out from that side's thigh joint.
 *
 * It re-measures whenever something that changes that outline changes: a mesh
 * shown or hidden, a material hidden, or a shape key that moves body vertices
 * (a "Hide Dress" slider). Face animation never triggers it, because shape keys
 * that only move the head are ignored. The work is spread over frames within a
 * work budget (estimated, so it is the same on every device); until a new measurement completes the previous one stays in use,
 * widened by whatever the running one has found so far (`pending` says which).
 */
export class BodySilhouette {
  /** Completed measurements (for tests and the debug readout). */
  scans = 0;
  private prep: MeshPrep[] | null = null;
  private prepJob: Generator<void, MeshPrep[]> | null = null;
  private scanJob: Generator<void, Outline> | null = null;
  private scanSig = "";
  private doneSig = "";
  private result: Outline | null = null;
  /** The measurement in progress: a lower bound that only grows until it completes. */
  private partial: Outline | null = null;
  private morphJob: Generator<void, void> | null = null;
  private morphsKnown = false;
  /** Shape-key values per prepared mesh when the running / last finished scan began. */
  private scanInf: (Float32Array | number[] | null)[] = [];
  private doneInf: (Float32Array | number[] | null)[] = [];
  private units = 0;

  constructor(
    private readonly meshes: THREE.SkinnedMesh[],
    private readonly body: Set<THREE.Object3D>,
    private readonly now: () => number = () => this.work,
  ) {}

  /** Estimated ms of work done so far (the default clock; see SCAN_STEP_MS). */
  private work = 0;

  /**
   * Outline extent on `side` from `below` bins under height `y` up to `above`
   * bins over it (default: the palm and fingers under a wrist), or -1.
   */
  at(side: "left" | "right", y: number, below = 2, above = 1, z?: number): number {
    let m = -1;
    // While a re-measure runs, whatever it has already found also counts, so a
    // newly shown skirt pushes out as soon as its vertices are reached.
    for (const r of this.pending ? [this.result, this.partial] : [this.result]) {
      if (!r) continue;
      const height = y / r.bin, b = Math.floor(height);
      const useDepth = z !== undefined && !this.pending;
      const depth = useDepth ? z / r.bin + DEPTH / 2 : 0;
      const d = Math.floor(depth);
      // A fingertip crossing a cell boundary used to kick the entire arm
      // outward in one frame. Blend between shared cell corners instead.
      // Each corner takes the wider of its neighbours, so the blend never
      // undercuts the original clearance, even at a narrow clothing flare.
      const band = (i: number, center: number) => {
        let local = -1;
        if (center >= 0 && center < DEPTH) {
          for (let j = Math.max(0, center - 2); j <= center + 2 && j < DEPTH; j++) {
            local = Math.max(local, r.slices[side][i * DEPTH + j]);
          }
        }
        // A sparse garment or incomplete scan needs the full band.
        return local < 0 ? r[side][i] : local;
      };
      let low = -1, high = -1;
      for (let i = Math.max(0, b - below - 1); i <= b + above + 1 && i < BINS; i++) {
        if (r[side][i] < 0) continue;
        let width = r[side][i];
        if (useDepth) {
          const here = band(i, d);
          width = THREE.MathUtils.lerp(Math.max(here, band(i, d - 1)), Math.max(here, band(i, d + 1)), depth - d);
        }
        if (i <= b + above) low = Math.max(low, width);
        if (i >= b - below) high = Math.max(high, width);
      }
      m = Math.max(m, THREE.MathUtils.lerp(low, high, height - b));
    }
    return m;
  }

  /**
   * How far forward the outline reaches around height `y`, in the root's frame
   * (`below` and `above` in bins), or null. `ahead` is the sign of forward z.
   */
  front(y: number, below: number, above: number, ahead: number): number | null {
    const r = this.result;
    if (!r) return null;
    const b = Math.floor(y / r.bin);
    for (let d = DEPTH - 1; d >= 0; d--) {
      const row = ahead > 0 ? d : DEPTH - 1 - d;
      for (let i = Math.max(0, b - below); i <= b + above && i < BINS; i++) {
        if (r.slices.left[i * DEPTH + row] >= 0 || r.slices.right[i * DEPTH + row] >= 0) return (d + 1 - DEPTH / 2) * r.bin;
      }
    }
    return null;
  }

  /** No outline yet, or the shown meshes changed and the new one isn't done. */
  get pending(): boolean {
    return !this.result || !!this.scanJob || !this.prep;
  }

  /** A complete outline exists (re-measures keep using it, widened by `at`). */
  get measured(): boolean {
    return !!this.result;
  }

  /** The vertices that make up the last completed outline on `side`: one per height and depth. */
  outermost(side: "left" | "right"): SkinVertex[] {
    return this.result?.outer[side].filter((v) => !!v) ?? [];
  }

  /** Advance pending work for at most `budgetMs`. */
  update(frame: SilhouetteFrame, budgetMs: number): void {
    // The first outline gets a bigger slice so it lands within a few frames
    // of the model appearing; later re-measures stay within the normal budget.
    const deadline = this.now() + (this.result ? budgetMs : budgetMs * FIRST_FACTOR);
    this.units = 0;
    const out = () => ++this.units % CHECK_EVERY === 0 && this.now() > deadline;
    const late = () => this.now() > deadline;
    if (!this.prep) {
      this.prepJob ??= this.prepare();
      if (!this.run(this.prepJob, late, (p) => { this.prep = p; }, PREP_STEP_MS)) return;
      this.prepJob = null;
    }
    // Which shape keys move the body is only needed to notice a later change,
    // so it's worked out after the first outline instead of delaying it. Then
    // that outline is labelled with the shape-key values it was measured at.
    if (!this.morphsKnown && this.result && !this.scanJob) {
      this.morphJob ??= this.findMorphs();
      if (this.run(this.morphJob, late, () => {}, PREP_STEP_MS)) {
        this.morphJob = null;
        // Unchanged meshes since: label it. Changed: the mismatch re-measures.
        const same = this.signature() === this.doneSig;
        this.morphsKnown = true;
        if (same) this.scanSig = this.doneSig = this.signature(this.doneInf);
      }
    }
    const sig = this.signature();
    if (sig !== this.scanSig) {
      this.scanSig = sig;
      this.scanJob = sig === this.doneSig ? null : this.scan(frame);
      this.scanInf = this.prep!.map((p) => p.mesh.morphTargetInfluences?.slice() ?? null);
      this.partial = null;
    }
    if (this.scanJob && this.run(this.scanJob, out, (r) => { this.result = r; this.partial = null; this.doneSig = sig; this.doneInf = this.scanInf; this.scans++; }, SCAN_STEP_MS)) this.scanJob = null;
  }

  private run<T>(job: Generator<void, T>, out: () => boolean, done: (v: T) => void, cost: number): boolean {
    for (;;) {
      const r = job.next();
      this.work += cost;
      if (r.done) { done(r.value); return true; }
      if (out()) return false;
    }
  }

  /** Shown meshes, their shown materials and (once known) body shape-key values, from `inf` or the live ones. */
  private signature(inf?: (Float32Array | number[] | null)[]): string {
    let s = "";
    this.prep!.forEach((p, m) => {
      if (!shown(p.mesh)) return;
      s += p.mesh.uuid + ":";
      for (const mat of materials(p.mesh)) s += materialShown(mat) ? "1" : "0";
      const w = inf ? inf[m] : p.mesh.morphTargetInfluences;
      if (w && this.morphsKnown) for (const k of p.morphs) s += "," + Math.round((w[k] ?? 0) * 20);
      s += ";";
    });
    return s;
  }

  /** Shape keys that move any body vertex (see MORPH_EPS), per mesh. */
  private *findMorphs(): Generator<void, void> {
    let n = 0;
    for (const p of this.prep!) {
      const g = p.mesh.geometry, pos = g.attributes.position;
      const targets = g.morphAttributes.position ?? [];
      const rel = g.morphTargetsRelative, eps2 = MORPH_EPS * MORPH_EPS;
      for (let k = 0; k < targets.length; k++) {
        const t = targets[k];
        const ta = t instanceof THREE.BufferAttribute && t.itemSize === 3 ? (t as THREE.BufferAttribute).array : null;
        for (const i of p.verts) {
          let dx = ta ? ta[i * 3] : t.getX(i), dy = ta ? ta[i * 3 + 1] : t.getY(i), dz = ta ? ta[i * 3 + 2] : t.getZ(i);
          if (!rel) { dx -= pos.getX(i); dy -= pos.getY(i); dz -= pos.getZ(i); }
          if (++n % PREP_CHUNK === 0) yield;
          if (dx * dx + dy * dy + dz * dz > eps2) { p.morphs.push(k); break; }
        }
      }
    }
  }

  /**
   * Topology only (no pose), done once with flat typed-array loops, yielding
   * every PREP_CHUNK vertices so it shares the frame budget without the
   * per-vertex overhead that held the first outline back.
   */
  private *prepare(): Generator<void, MeshPrep[]> {
    const out: MeshPrep[] = [];
    let n = 0;
    for (const mesh of this.meshes) {
      const g = mesh.geometry, pos = g.attributes.position, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
      if (!pos || !si || !sw) continue;
      const bodyBone = mesh.skeleton.bones.map((b) => this.body.has(b));
      const slotOf = new Uint16Array(pos.count);
      const index = g.index?.array;
      for (const grp of g.groups) {
        const end = Math.min(grp.start + grp.count, index ? index.length : pos.count), m = grp.materialIndex ?? 0;
        for (let i = grp.start; i < end; i++) slotOf[index ? index[i] : i] = m;
      }
      const verts: number[] = [];
      const plain = !(si as THREE.BufferAttribute).normalized && !(sw as THREE.BufferAttribute).normalized && si.itemSize === 4 && sw.itemSize === 4 && si instanceof THREE.BufferAttribute && sw instanceof THREE.BufferAttribute;
      const sia = plain ? (si as THREE.BufferAttribute).array : null, swa = plain ? (sw as THREE.BufferAttribute).array : null;
      for (let i = 0; i < pos.count; i++) {
        let best = -1, bw = 0;
        for (let c = 0; c < 4; c++) {
          const w = swa ? swa[i * 4 + c] : sw.getComponent(i, c);
          if (w > bw) { bw = w; best = sia ? sia[i * 4 + c] : si.getComponent(i, c); }
        }
        if (bodyBone[best]) verts.push(i);
        if (++n % PREP_CHUNK === 0) yield;
      }
      if (!verts.length) continue;
      const v = Uint32Array.from(verts);
      out.push({ mesh, verts: v, slot: Uint16Array.from(v, (i) => slotOf[i]), morphs: [] });
    }
    return out;
  }

  private *scan(f: SilhouetteFrame): Generator<void, Outline> {
    const bin = f.hipWidth * 0.1, mid = (f.lx + f.rx) / 2;
    const left = new Float32Array(BINS).fill(-1), right = new Float32Array(BINS).fill(-1);
    const slices = { left: new Float32Array(BINS * DEPTH).fill(-1), right: new Float32Array(BINS * DEPTH).fill(-1) };
    const outer: Outline["outer"] = { left: [], right: [] };
    this.partial = { left, right, bin, slices, outer };
    const v = new THREE.Vector3();
    // Every vertex once, interleaved: a sparse pass over all meshes first, so
    // the partial outline (see at) is roughly the whole shape within a few frames.
    for (let o = 0; o < STRIDE; o++) for (const p of this.prep!) {
      if (!shown(p.mesh)) continue;
      const mats = materials(p.mesh);
      for (let j = o; j < p.verts.length; j += STRIDE) {
        yield;
        if (!materialShown(mats[p.slot[j]] ?? mats[0])) continue;
        p.mesh.getVertexPosition(p.verts[j], v);
        v.applyMatrix4(p.mesh.matrixWorld).applyMatrix4(f.toLocal);
        const b = Math.floor(v.y / bin);
        if (b < 0 || b >= BINS) continue;
        const isLeft = (v.x > mid) === (f.lx > mid);
        const leg = isLeft ? f.lx : f.rx, band = isLeft ? left : right;
        const width = ((v.x - leg) * Math.sign(leg - mid)) / f.hipWidth;
        band[b] = Math.max(band[b], width);
        const d = Math.floor(v.z / bin) + DEPTH / 2;
        if (d >= 0 && d < DEPTH) {
          const a = isLeft ? slices.left : slices.right, index = b * DEPTH + d;
          if (width > a[index]) {
            a[index] = width;
            (isLeft ? outer.left : outer.right)[index] = { mesh: p.mesh, index: p.verts[j] };
          }
        }
      }
    }
    return { left, right, bin, slices, outer };
  }
}
