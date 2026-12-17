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

const BINS = 64;
/** A morph matters once it moves a body vertex this far (model units, ~m). */
const MORPH_EPS = 0.003;
const CHECK_EVERY = 64;
const FIRST_FACTOR = 6;
const PREP_CHUNK = 2048;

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
 * time budget; until a new measurement completes the previous one stays in use.
 */
export class BodySilhouette {
  /** Completed measurements (for tests and the debug readout). */
  scans = 0;
  private prep: MeshPrep[] | null = null;
  private prepJob: Generator<void, MeshPrep[]> | null = null;
  private scanJob: Generator<void, { left: Float32Array; right: Float32Array; bin: number }> | null = null;
  private scanSig = "";
  private doneSig = "";
  private result: { left: Float32Array; right: Float32Array; bin: number } | null = null;
  private units = 0;

  constructor(
    private readonly meshes: THREE.SkinnedMesh[],
    private readonly body: Set<THREE.Object3D>,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /**
   * Outline extent on `side` from `below` bins under height `y` up to `above`
   * bins over it (default: the palm and fingers under a wrist), or -1.
   */
  at(side: "left" | "right", y: number, below = 2, above = 1): number {
    const r = this.result;
    if (!r) return -1;
    const a = side === "left" ? r.left : r.right, b = Math.floor(y / r.bin);
    let m = -1;
    for (let i = b - below; i <= b + above; i++) if (i >= 0 && i < BINS) m = Math.max(m, a[i]);
    return m;
  }

  /** Advance pending work for at most `budgetMs`. */
  update(frame: SilhouetteFrame, budgetMs: number): void {
    // The first outline gets a bigger slice so it lands within a few frames
    // of the model appearing; later re-measures stay within the normal budget.
    const deadline = this.now() + (this.result ? budgetMs : budgetMs * FIRST_FACTOR);
    this.units = 0;
    const out = () => ++this.units % CHECK_EVERY === 0 && this.now() > deadline;
    if (!this.prep) {
      this.prepJob ??= this.prepare();
      if (!this.run(this.prepJob, () => this.now() > deadline, (p) => { this.prep = p; })) return;
      this.prepJob = null;
    }
    const sig = this.signature();
    if (sig !== this.scanSig) {
      this.scanSig = sig;
      this.scanJob = sig === this.doneSig ? null : this.scan(frame);
    }
    if (this.scanJob && this.run(this.scanJob, out, (r) => { this.result = r; this.doneSig = sig; this.scans++; })) this.scanJob = null;
  }

  private run<T>(job: Generator<void, T>, out: () => boolean, done: (v: T) => void): boolean {
    for (;;) {
      const r = job.next();
      if (r.done) { done(r.value); return true; }
      if (out()) return false;
    }
  }

  private signature(): string {
    let s = "";
    for (const p of this.prep!) {
      if (!shown(p.mesh)) continue;
      s += p.mesh.uuid + ":";
      for (const mat of materials(p.mesh)) s += materialShown(mat) ? "1" : "0";
      const inf = p.mesh.morphTargetInfluences;
      if (inf) for (const k of p.morphs) s += "," + Math.round((inf[k] ?? 0) * 20);
      s += ";";
    }
    return s;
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
      const morphs: number[] = [];
      const targets = g.morphAttributes.position ?? [];
      const rel = g.morphTargetsRelative, eps2 = MORPH_EPS * MORPH_EPS;
      for (let k = 0; k < targets.length; k++) {
        const t = targets[k];
        const ta = t instanceof THREE.BufferAttribute && t.itemSize === 3 ? (t as THREE.BufferAttribute).array : null;
        for (const i of verts) {
          let dx = ta ? ta[i * 3] : t.getX(i), dy = ta ? ta[i * 3 + 1] : t.getY(i), dz = ta ? ta[i * 3 + 2] : t.getZ(i);
          if (!rel) { dx -= pos.getX(i); dy -= pos.getY(i); dz -= pos.getZ(i); }
          if (++n % PREP_CHUNK === 0) yield;
          if (dx * dx + dy * dy + dz * dz > eps2) { morphs.push(k); break; }
        }
      }
      const v = Uint32Array.from(verts);
      out.push({ mesh, verts: v, slot: Uint16Array.from(v, (i) => slotOf[i]), morphs });
    }
    return out;
  }

  private *scan(f: SilhouetteFrame): Generator<void, { left: Float32Array; right: Float32Array; bin: number }> {
    const bin = f.hipWidth * 0.1, mid = (f.lx + f.rx) / 2;
    const left = new Float32Array(BINS).fill(-1), right = new Float32Array(BINS).fill(-1);
    const v = new THREE.Vector3();
    for (const p of this.prep!) {
      if (!shown(p.mesh)) continue;
      const mats = materials(p.mesh);
      for (let j = 0; j < p.verts.length; j++) {
        yield;
        if (!materialShown(mats[p.slot[j]] ?? mats[0])) continue;
        p.mesh.getVertexPosition(p.verts[j], v);
        v.applyMatrix4(p.mesh.matrixWorld).applyMatrix4(f.toLocal);
        const b = Math.floor(v.y / bin);
        if (b < 0 || b >= BINS) continue;
        if (v.x > mid === f.lx > mid) left[b] = Math.max(left[b], ((v.x - f.lx) * Math.sign(f.lx - mid)) / f.hipWidth);
        else right[b] = Math.max(right[b], ((v.x - f.rx) * Math.sign(f.rx - mid)) / f.hipWidth);
      }
    }
    return { left, right, bin };
  }
}
