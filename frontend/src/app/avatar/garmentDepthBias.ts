import { useEffect } from "react";
import * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { VRM } from "@pixiv/three-vrm";
import type { ControlsSpec } from "./modelControls";
import { tileSource } from "./utils";

/**
 * TASK-3641: a wrap skirt follows the hips with smooth weights while the thigh
 * under it follows the leg, so a pose that swings a leg pushes a little skin
 * out through the cloth. Instead of moving any geometry, worn wardrobe pieces
 * are drawn as if a hair nearer the camera, so skin up to GARMENT_DEPTH_BIAS
 * beyond the cloth still loses the depth test and stays hidden. Only depth is
 * biased: the garment's on-screen position and shading are unchanged.
 *
 * Hip and thigh skin also gives way by THIGH_DEPTH_YIELD more: in some poses a
 * leg pushes up to about 5 cm through a skirt's hem. It is the
 * skin that yields, not the cloth that comes nearer, so a hand resting on the
 * skirt stays in front of it. Knees and below don't yield, or the floor would
 * cover the feet. Much more than this and cloth behind a bare thigh starts to
 * show at the thigh's outline, most of all along a slit at the outer thigh. The
 * inner thigh goes deeper, up to about 9 cm when a hip sways out, and has no
 * slit to spoil, so it yields INNER_THIGH_DEPTH_YIELD. Only skin the leg moves
 * does: further back, underwear would show along the seat.
 */
export const GARMENT_DEPTH_BIAS = 0.015; // metres along the view ray
export const THIGH_DEPTH_YIELD = 0.06; // metres along the view ray
export const INNER_THIGH_DEPTH_YIELD = 0.1; // metres along the view ray

const MARK = "bawthubGarmentBias";
const YIELD_MARK = "bawthubThighYield";
const YIELD_ATTRIBUTE = "bawthubYield";
/** Shift only the depth of a vertex along the view ray; negative is nearer. */
const depthShift = (metres: string) => `
  #include <project_vertex>
  {
    vec4 bhShifted = mvPosition;
    bhShifted.xyz += normalize(mvPosition.xyz) * ${metres};
    vec4 bhClip = projectionMatrix * bhShifted;
    gl_Position.z = bhClip.z / bhClip.w * gl_Position.w;
  }
`;
const BIAS_GLSL = depthShift((-GARMENT_DEPTH_BIAS).toFixed(4));
const YIELD_GLSL = depthShift(YIELD_ATTRIBUTE);

/** The wardrobe pieces: nodes a menu control shows and hides. */
export function wardrobeNodes(parser: GLTFParser, scene: THREE.Object3D, spec: ControlsSpec): THREE.Object3D[] {
  const names = new Set<string>();
  for (const a of spec.baseline) if (a.kind === "visible") names.add(a.node);
  for (const rows of Object.values(spec.effects)) for (const r of rows) for (const a of r.actions) if (a.kind === "visible") names.add(a.node);
  const nodeIndex = new Map<string, number>();
  (parser.json.nodes ?? []).forEach((n: { name?: string }, i: number) => { if (n.name && !nodeIndex.has(n.name)) nodeIndex.set(n.name, i); });
  const byIndex = new Map<number, THREE.Object3D>();
  scene.traverse((o) => {
    const a = parser.associations.get(o);
    if (a && a.nodes !== undefined && !byIndex.has(a.nodes)) byIndex.set(a.nodes, o);
  });
  const out: THREE.Object3D[] = [];
  for (const name of names) {
    const idx = /^#\d+$/.test(name) ? Number(name.slice(1)) : nodeIndex.get(name);
    const o = idx === undefined ? undefined : byIndex.get(idx);
    if (o) out.push(o);
  }
  return out;
}

type Biasable = THREE.Material & { userData: Record<string, unknown> };

const materialsOf = (mesh: THREE.Mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as Biasable[];

/** Patch a material's vertex shader once. Returns its undo. */
function patchVertex(mat: Biasable, mark: string, edit: (vertexShader: string) => string): () => void {
  const compile = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey;
  mat.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    shader.vertexShader = edit(shader.vertexShader);
  };
  mat.customProgramCacheKey = function () { return `${key.call(this)}|${mark}`; };
  mat.userData[mark] = true;
  mat.needsUpdate = true;
  return () => {
    mat.onBeforeCompile = compile;
    mat.customProgramCacheKey = key;
    delete mat.userData[mark];
    mat.needsUpdate = true;
  };
}

/** Bias opaque garment materials' depth toward the camera. Returns a cleanup. */
export function installGarmentDepthBias(garments: THREE.Object3D[]): () => void {
  const undo: (() => void)[] = [];
  for (const g of garments) g.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const mat of materialsOf(mesh)) {
      // See-through cloth (lace, fishnet) must show the skin behind it.
      if (!mat || mat.transparent || mat.userData[MARK]) continue;
      undo.push(patchVertex(mat, MARK, (v) => v.replace("#include <project_vertex>", BIAS_GLSL)));
    }
  });
  return () => { for (const u of undo) u(); };
}

export interface ThighBones { hips: THREE.Object3D; spine: THREE.Object3D; upperLegs: THREE.Object3D[]; lowerLegs: THREE.Object3D[]; hands: THREE.Object3D[]; feet: THREE.Object3D[] }

export function thighBones(vrm: VRM): ThighBones | null {
  const bone = (name: Parameters<VRM["humanoid"]["getRawBoneNode"]>[0]) => vrm.humanoid?.getRawBoneNode(name) ?? null;
  const hips = bone("hips"), spine = bone("spine");
  const upperLegs = [bone("leftUpperLeg"), bone("rightUpperLeg")], lowerLegs = [bone("leftLowerLeg"), bone("rightLowerLeg")];
  const hands = [bone("leftHand"), bone("rightHand")].filter((h) => h !== null);
  const feet = [bone("leftFoot"), bone("rightFoot")].filter((f) => f !== null);
  if (!hips || !spine || upperLegs.includes(null) || lowerLegs.includes(null) || !hands.length || !feet.length) return null;
  return { hips, spine, upperLegs: upperLegs as THREE.Object3D[], lowerLegs: lowerLegs as THREE.Object3D[], hands, feet };
}

/** Everything under `root` (itself included), stopping at `stops`. */
function bonesUnder(root: THREE.Object3D, stops: THREE.Object3D[], out = new Set<THREE.Object3D>()): Set<THREE.Object3D> {
  if (stops.includes(root)) return out;
  out.add(root);
  for (const c of root.children) bonesUnder(c, stops, out);
  return out;
}

/**
 * How far between the legs a vertex sits in the rest pose: 1 at the middle, to
 * halfway out to the hip joints, then falling to 0 at the joints and beyond.
 */
function innerThigh(mesh: THREE.SkinnedMesh, bones: ThighBones): (i: number) => number {
  const joints = bones.upperLegs.map((l) => mesh.skeleton.bones.indexOf(l as THREE.Bone));
  if (joints.length !== 2 || joints.includes(-1)) return () => 0;
  const [left, right] = joints.map((j) => new THREE.Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[j].clone().invert()));
  const middle = left.clone().add(right).multiplyScalar(0.5);
  const out = left.sub(right);
  const half = out.length() / 2;
  if (!half) return () => 0;
  out.normalize();
  const { position } = mesh.geometry.attributes;
  const v = new THREE.Vector3();
  return (i) => {
    const away = Math.abs(v.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix).sub(middle).dot(out)) / half;
    return THREE.MathUtils.clamp(2 - 2 * away, 0, 1);
  };
}

/**
 * How many metres each vertex of the body yields to cloth, by how much it
 * follows the hips and thighs, or null for anything but the body. The body is
 * what reaches both the hands and the feet: a dress or a long sweater follows
 * the thighs and, at the cuffs, the hands. Clothes can't be told by the
 * wardrobe alone: a model's menu may leave some out. A body cut into pieces is
 * judged whole (`pieces`): a hip patch that stopped yielding on its own would
 * draw in front of cloth its neighbour is behind, a crack along the cut.
 */
export function thighYield(mesh: THREE.SkinnedMesh, bones: ThighBones, pieces: THREE.SkinnedMesh[] = [mesh]): Float32Array | null {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  if (!skinIndex || !skinWeight) return null;
  const hipSet = bonesUnder(bones.hips, [bones.spine, ...bones.lowerLegs]);
  const legSet = new Set(bones.upperLegs.flatMap((l) => [...bonesUnder(l, bones.lowerLegs)]));
  const reaches = (ends: THREE.Object3D[]) => {
    const set = new Set(ends.flatMap((e) => [...bonesUnder(e, [])]));
    return pieces.some((p) => follows(p, set));
  };
  if (!reaches(bones.hands) || !reaches(bones.feet)) return null;
  const inHips = mesh.skeleton.bones.map((b) => hipSet.has(b));
  const inLegs = mesh.skeleton.bones.map((b) => legSet.has(b));
  const out = new Float32Array(skinIndex.count);
  const inner = innerThigh(mesh, bones);
  for (let i = 0; i < out.length; i++) for (let k = 0; k < 4; k++) {
    const w = skinWeight.getComponent(i, k);
    if (!(w > 0)) continue;
    const b = skinIndex.getComponent(i, k);
    if (inHips[b]) out[i] += w * THIGH_DEPTH_YIELD;
    if (inLegs[b]) out[i] += w * (INNER_THIGH_DEPTH_YIELD - THIGH_DEPTH_YIELD) * inner(i);
  }
  return out;
}

/** Whether any vertex of the mesh follows one of these bones. */
function follows(mesh: THREE.SkinnedMesh, bones: Set<THREE.Object3D>): boolean {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  if (!skinIndex || !skinWeight) return false;
  const inSet = mesh.skeleton.bones.map((b) => bones.has(b));
  for (let i = 0; i < skinIndex.count; i++) for (let k = 0; k < 4; k++) {
    if (skinWeight.getComponent(i, k) > 0 && inSet[skinIndex.getComponent(i, k)]) return true;
  }
  return false;
}

/** Let hip and thigh skin lose the depth test to cloth just behind it. Returns a cleanup. */
export function installThighYield(scene: THREE.Object3D, garments: THREE.Object3D[], bones: ThighBones): () => void {
  const undo: (() => void)[] = [];
  const worn = new Set<THREE.Object3D>();
  for (const g of garments) g.traverse((o) => { worn.add(o); });
  const skins: THREE.SkinnedMesh[] = [];
  const rest: THREE.Mesh[] = [];
  scene.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh && !worn.has(o)) skins.push(o as THREE.SkinnedMesh);
    if ((o as THREE.Mesh).isMesh) rest.push(o as THREE.Mesh);
  });
  const setYield = (geometry: THREE.BufferGeometry, metres: Float32Array) => {
    geometry.setAttribute(YIELD_ATTRIBUTE, new THREE.BufferAttribute(metres, 1));
    undo.push(() => { geometry.deleteAttribute(YIELD_ATTRIBUTE); });
  };
  const patched = new Set<THREE.Material>();
  const pieces = new Map<THREE.Object3D, THREE.SkinnedMesh[]>();
  for (const mesh of skins) pieces.set(tileSource(mesh), [...(pieces.get(tileSource(mesh)) ?? []), mesh]);
  for (const mesh of skins) {
    const mats = materialsOf(mesh).filter((m) => m && !m.userData[MARK]);
    const metres = mats.length && !mesh.geometry.getAttribute(YIELD_ATTRIBUTE) ? thighYield(mesh, bones, pieces.get(tileSource(mesh))) : null;
    if (!metres) continue;
    setYield(mesh.geometry, metres);
    for (const mat of mats) {
      if (patched.has(mat) || mat.userData[YIELD_MARK]) continue;
      patched.add(mat);
      undo.push(patchVertex(mat, YIELD_MARK, (v) => `attribute float ${YIELD_ATTRIBUTE};\n${v.replace("#include <project_vertex>", YIELD_GLSL)}`));
    }
  }
  // A mesh that only shares a patched material doesn't yield.
  for (const mesh of rest) if (!mesh.geometry.getAttribute(YIELD_ATTRIBUTE) && materialsOf(mesh).some((m) => patched.has(m))) {
    setYield(mesh.geometry, new Float32Array(mesh.geometry.getAttribute("position").count));
  }
  return () => { for (const u of undo) u(); };
}

export function useGarmentDepthBias(scene: THREE.Object3D, parser: GLTFParser, spec: ControlsSpec | null, vrm?: VRM): void {
  useEffect(() => {
    if (!spec) return;
    const garments = wardrobeNodes(parser, scene, spec);
    if (!garments.length) return;
    const unbias = installGarmentDepthBias(garments);
    const bones = vrm ? thighBones(vrm) : null;
    const unyield = bones ? installThighYield(scene, garments, bones) : null;
    return () => { unyield?.(); unbias(); };
  }, [scene, parser, spec, vrm]);
}
