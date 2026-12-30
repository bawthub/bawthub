// Opt-in runtime spring physics for hair and soft body parts (TASK-3345).
//
// A model can carry a root glTF `extras.bawthubPhysics` block describing spring
// chains and colliders by node / humanoid-bone name. A model without the block
// gets nothing here and renders exactly as before. Nodes that already belong to
// the model's own VRM spring chains are never touched.
//
// Runs after vrm.update() each frame (the hook subscribes after useLipSync), on
// a fixed 60 Hz step so the feel doesn't change with the display refresh rate.
import * as THREE from "three";
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type { VRM } from "@pixiv/three-vrm";
import {
  VRMSpringBoneCollider,
  VRMSpringBoneColliderShapeCapsule,
  VRMSpringBoneColliderShapeSphere,
  VRMSpringBoneJoint,
  VRMSpringBoneManager,
  type VRMSpringBoneColliderGroup,
} from "@pixiv/three-vrm";

type Vec3 = [number, number, number];

export interface PhysicsSettings {
  stiffness: number;
  dragForce: number;
  gravityPower?: number;
  hitRadius?: number;
}

export interface PhysicsCollider {
  id: string;
  /** Humanoid bone the collider rides on (e.g. "head", "leftUpperArm"). */
  bone: string;
  shape: "sphere" | "capsule";
  offset?: Vec3;
  /** Capsule end in the bone's local space… */
  tail?: Vec3;
  /** …or the local position of this humanoid child bone. */
  tailBone?: string;
  radius: number;
  /** false keeps this collider at its authored radius instead of shrinking it
   *  to clear rest-pose tails (for a collider meant to push hair out). */
  fit?: boolean;
}

export interface PhysicsChain {
  /** Node names whose descendants become spring joints. */
  roots: string[];
  /** Also make each root itself a joint (default false: roots are anchors). */
  includeRoot?: boolean;
  /** Only the root joint, no descendants (soft body parts). */
  single?: boolean;
  /** Case-insensitive name pattern for anchor nodes inside the chain: not
   *  jointed themselves, but their descendants are. */
  skip?: string;
  settings: PhysicsSettings;
  /** Per-node settings by case-insensitive name pattern; first match wins. */
  overrides?: { match: string; settings: PhysicsSettings; colliders?: string[] }[];
  colliders?: string[];
  /** The modelled pose already hangs under gravity (default false): the chain
   *  settles exactly there with the body upright, however strong the gravity,
   *  and only a tilt or a movement swings it away. */
  balanced?: boolean;
  /** Hold the chain at rest while this blend shape is on. For a style made by
   *  morphing a mesh that is still skinned to the chain (e.g. a "short hair"
   *  morph of long hair), swinging the bones would move the morphed vertices
   *  around the wrong pivot. `mesh` limits the lookup to one mesh by name. */
  gate?: PhysicsGate;
}

export interface PhysicsGate {
  morph: string;
  mesh?: string;
  /** Influence above which the chain is held (default 0.5). */
  above?: number;
}

export interface PhysicsProfile {
  version: 1;
  colliders?: PhysicsCollider[];
  chains: PhysicsChain[];
  /** Shrink colliders so every rest-pose tail clears them (default true). */
  fitColliders?: boolean;
}

/** Fixed simulation step and the most steps one frame may run. */
export const PHYSICS_STEP = 1 / 60;
const MAX_STEPS = 4;
/** How long a gated chain takes to ease in or out of its rest hold. */
export const GATE_EASE_S = 0.3;
const IDENTITY = new THREE.Matrix4();
/** A frame gap this long means the tab was hidden or the app stalled. */
export const RESET_GAP_S = 0.25;
/** The model root moving this far in one frame is a teleport. */
export const RESET_JUMP_M = 0.5;

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const vec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(num);

function okSettings(s: unknown): s is PhysicsSettings {
  const o = s as PhysicsSettings | null;
  return !!o && num(o.stiffness) && num(o.dragForce)
    && (o.gravityPower === undefined || num(o.gravityPower))
    && (o.hitRadius === undefined || num(o.hitRadius));
}

function okGate(g: unknown): g is PhysicsGate {
  const o = g as PhysicsGate | null;
  const name = (v: unknown) => typeof v === "string" && v.trim() !== "";
  return !!o && name(o.morph) && (o.mesh === undefined || name(o.mesh))
    && (o.above === undefined || num(o.above));
}

/** Read and validate the profile; anything malformed means "no physics". */
export function readPhysicsProfile(json: unknown): PhysicsProfile | null {
  const raw = (json as { extras?: { bawthubPhysics?: unknown } } | null)?.extras?.bawthubPhysics as
    Partial<PhysicsProfile> | undefined;
  if (!raw || typeof raw !== "object" || raw.version !== 1 || !Array.isArray(raw.chains) || raw.chains.length === 0) return null;
  const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
  const re = (v: unknown) => { if (typeof v !== "string") return false; try { new RegExp(v, "i"); return true; } catch { return false; } };
  if (raw.colliders !== undefined && !Array.isArray(raw.colliders)) return null;
  const ids = new Set<string>();
  for (const c of raw.colliders ?? []) {
    if (!c || typeof c.id !== "string" || typeof c.bone !== "string" || !num(c.radius) || c.radius <= 0) return null;
    if (c.shape !== "sphere" && c.shape !== "capsule") return null;
    if (c.offset !== undefined && !vec(c.offset)) return null;
    if (c.tail !== undefined && !vec(c.tail)) return null;
    if (c.tailBone !== undefined && typeof c.tailBone !== "string") return null;
    if (c.fit !== undefined && typeof c.fit !== "boolean") return null;
    ids.add(c.id);
  }
  const okIds = (v: unknown) => v === undefined || (strs(v) && v.every((id) => ids.has(id)));
  for (const c of raw.chains) {
    if (!c || !strs(c.roots) || !okSettings(c.settings) || !okIds(c.colliders)) return null;
    if (c.skip !== undefined && !re(c.skip)) return null;
    if (c.overrides !== undefined && !Array.isArray(c.overrides)) return null;
    if (c.gate !== undefined && !okGate(c.gate)) return null;
    if (c.balanced !== undefined && typeof c.balanced !== "boolean") return null;
    for (const o of c.overrides ?? []) {
      if (!o || !re(o.match) || !okSettings(o.settings) || !okIds(o.colliders)) return null;
    }
  }
  return raw as PhysicsProfile;
}

/** Spring joints built from a profile, stepped on a fixed clock. */
export class ProfilePhysics {
  readonly manager = new VRMSpringBoneManager();
  readonly jointCount: number;
  private acc = 0;
  private lastRoot = new THREE.Vector3();
  private rootSeen = false;
  private colliders: VRMSpringBoneCollider[] = [];
  /** Colliders the profile marked `fit: false`. */
  private fixed = new Set<VRMSpringBoneCollider>();
  private autoUpdate = new Map<THREE.Object3D, boolean>();
  /** `hold` eases between 0 (free) and 1 (at rest) so crossing the gate never snaps. */
  private gates: { above: number; targets: { mesh: THREE.Mesh; index: number }[]; joints: VRMSpringBoneJoint[]; hold: number | null }[] = [];
  /** Joints of balanced chains, parent first, with their modelled rotation. */
  private modelled = new Map<VRMSpringBoneJoint, THREE.Quaternion>();
  /** Scene world scale the joints were built at; radii are profile units × this. */
  readonly scale: number;
  enabled = true;

  constructor(private readonly vrm: VRM, profile: PhysicsProfile) {
    const scene = vrm.scene;
    scene.updateMatrixWorld(true);
    // Profile radii are in model units; the viewer may scale the scene, and
    // three-vrm applies radius/hitRadius in world units.
    const k = scene.getWorldScale(new THREE.Vector3()).x || 1;
    this.scale = k;
    const native = new Set<THREE.Object3D>();
    vrm.springBoneManager?.joints.forEach((j) => native.add(j.bone));

    const byId = new Map<string, VRMSpringBoneCollider>();
    for (const c of profile.colliders ?? []) {
      const bone = vrm.humanoid?.getRawBoneNode(c.bone as never);
      if (!bone) continue;
      const offset = new THREE.Vector3(...(c.offset ?? [0, 0, 0]));
      let shape;
      if (c.shape === "sphere") {
        shape = new VRMSpringBoneColliderShapeSphere({ offset, radius: c.radius * k });
      } else {
        const tb = c.tailBone ? vrm.humanoid?.getRawBoneNode(c.tailBone as never) : null;
        const tail = c.tail ? new THREE.Vector3(...c.tail) : tb ? tb.position.clone() : offset.clone();
        shape = new VRMSpringBoneColliderShapeCapsule({ offset, tail, radius: c.radius * k });
      }
      const col = new VRMSpringBoneCollider(shape);
      bone.add(col);
      byId.set(c.id, col);
      this.colliders.push(col);
      if (c.fit === false) this.fixed.add(col);
    }
    const groups = (ids: string[] | undefined): VRMSpringBoneColliderGroup[] => {
      const cs = (ids ?? []).map((id) => byId.get(id)).filter((c): c is VRMSpringBoneCollider => !!c);
      return cs.length ? [{ colliders: cs, name: ids!.join("+") }] : [];
    };

    const gravityDir = new THREE.Vector3(0, -1, 0);
    const kidsOf = (o: THREE.Object3D) => o.children.filter((c) => !(c instanceof VRMSpringBoneCollider) && (c as { isBone?: boolean }).isBone !== false && !(c as THREE.Mesh).isMesh);
    const add = (bone: THREE.Object3D, child: THREE.Object3D | null, chain: PhysicsChain) => {
      if (native.has(bone)) return;
      this.autoUpdate.set(bone, bone.matrixAutoUpdate);
      const ov = chain.overrides?.find((o) => new RegExp(o.match, "i").test(bone.name));
      const s = ov?.settings ?? chain.settings;
      const j = new VRMSpringBoneJoint(bone, child, {
        hitRadius: (s.hitRadius ?? 0.012) * k, stiffness: s.stiffness, dragForce: s.dragForce,
        gravityPower: s.gravityPower ?? 0, gravityDir,
      }, groups(ov?.colliders ?? chain.colliders));
      this.manager.addJoint(j);
      gated?.push(j);
      if (chain.balanced) this.modelled.set(j, bone.quaternion.clone());
      native.add(bone);
    };
    const walk = (o: THREE.Object3D, chain: PhysicsChain, isRoot: boolean) => {
      const kids = kidsOf(o);
      const anchor = chain.skip ? new RegExp(chain.skip, "i").test(o.name) : false;
      if ((!isRoot || chain.includeRoot || chain.single) && !anchor) add(o, kids[0] ?? null, chain);
      if (chain.single) return;
      kids.forEach((k) => walk(k, chain, false));
    };
    const sameName = (o: THREE.Object3D | null, name: string) =>
      !!o && (o.name === name || o.name === THREE.PropertyBinding.sanitizeNodeName(name));
    let gated: VRMSpringBoneJoint[] | null = null;
    for (const chain of profile.chains) {
      gated = null;
      if (chain.gate) {
        const { morph, mesh } = chain.gate;
        const targets: { mesh: THREE.Mesh; index: number }[] = [];
        scene.traverse((o) => {
          const m = o as THREE.Mesh;
          const index = m.isMesh ? m.morphTargetDictionary?.[morph] : undefined;
          // A multi-material glTF mesh loads as a group of primitive meshes.
          if (index !== undefined && (!mesh || sameName(m, mesh) || sameName(m.parent, mesh))) targets.push({ mesh: m, index });
        });
        if (targets.length) {
          gated = [];
          this.gates.push({ above: chain.gate.above ?? 0.5, targets, joints: gated, hold: null });
        }
      }
      for (const name of chain.roots) {
        // GLTFLoader sanitizes node names (drops "." and other reserved
        // characters), so look up the profile's raw name both ways.
        const root = scene.getObjectByName(name) ?? scene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(name));
        if (root) walk(root, chain, true);
      }
    }
    this.jointCount = this.manager.joints.size;
    this.manager.setInitState();
    if (profile.fitColliders !== false) this.inRestPose(() => this.fit());
    this.manager.setInitState();
    if (this.modelled.size) this.inRestPose(() => this.balance());
  }

  /**
   * Aim each balanced joint's spring a little above its modelled direction, so
   * that spring and gravity together pull it exactly onto that direction.
   * Gravity must be weaker than the spring; a joint where it isn't sags.
   */
  private balance(): void {
    const from = new THREE.Vector3(), dir = new THREE.Vector3(), aim = new THREE.Vector3();
    const turn = new THREE.Quaternion(), parent = new THREE.Quaternion();
    for (const [j, modelled] of this.modelled) {
      const { gravityPower, stiffness, gravityDir } = j.settings;
      const pull = gravityPower / stiffness;
      if (!(pull > 0 && pull < 1)) continue;
      const inner = j as unknown as { _initialLocalRotation: THREE.Quaternion; _initialLocalMatrix: THREE.Matrix4 };
      from.setFromMatrixPosition(j.bone.matrixWorld);
      dir.copy(j.initialLocalChildPosition).applyMatrix4(j.bone.matrixWorld).sub(from).normalize();
      // aim + pull * gravityDir must point along dir, with aim of length 1.
      const along = pull * dir.dot(gravityDir);
      aim.copy(dir).multiplyScalar(along + Math.sqrt(1 - pull * pull + along * along)).addScaledVector(gravityDir, -pull).normalize();
      turn.setFromUnitVectors(dir, aim);
      j.bone.parent?.getWorldQuaternion(parent);
      inner._initialLocalRotation.copy(parent).invert().multiply(turn).multiply(parent).multiply(modelled);
      inner._initialLocalMatrix.compose(j.bone.position, inner._initialLocalRotation, j.bone.scale);
    }
  }

  /** Put one joint at rest; a balanced one rests at its modelled rotation, not at its spring's aim. */
  private rest(j: VRMSpringBoneJoint): void {
    const modelled = this.modelled.get(j);
    if (!modelled) { j.reset(); return; }
    const aim = (j as unknown as { _initialLocalRotation: THREE.Quaternion })._initialLocalRotation;
    const keep = aim.clone();
    aim.copy(modelled);
    j.reset();
    aim.copy(keep);
  }

  private restAll(): void {
    this.manager.reset();
    for (const j of this.modelled.keys()) this.rest(j);
  }

  /**
   * Run `fn` with the body in the model's rest pose, then put the current pose
   * back. Physics is built on the first frame, after the motion controller
   * already posed the body; fitting colliders against arms hanging through the
   * hair would shrink the arm colliders to nothing.
   */
  private inRestPose(fn: () => void): void {
    const h = this.vrm.humanoid;
    if (!h?.humanBones || !h.resetNormalizedPose) { fn(); return; }
    const saved: { node: THREE.Object3D; q: THREE.Quaternion; p: THREE.Vector3 }[] = [];
    for (const name of Object.keys(h.humanBones)) {
      for (const node of [h.getNormalizedBoneNode(name as never), h.getRawBoneNode(name as never)]) {
        if (node) saved.push({ node, q: node.quaternion.clone(), p: node.position.clone() });
      }
    }
    try {
      h.resetNormalizedPose();
      h.update();
      this.vrm.scene.updateMatrixWorld(true);
      fn();
    } finally {
      for (const s of saved) { s.node.quaternion.copy(s.q); s.node.position.copy(s.p); }
      this.vrm.scene.updateMatrixWorld(true);
    }
  }

  /**
   * Make every rest-pose tail clear its colliders by 3 mm. Hair often rests on
   * the shoulders or chest, so a strand lying inside a collider gets its own
   * smaller copy of that collider; every other strand keeps the full size.
   * (Shrinking the shared collider instead let one draped strand switch it off
   * for the whole head of hair.)
   */
  private fit(): void {
    const tail = new THREE.Vector3();
    const p = new THREE.Vector3();
    const floor = 0.005 * this.scale;
    const bucket = 0.005 * this.scale;
    for (const c of [...this.colliders]) {
      if (this.fixed.has(c)) continue;
      c.updateWorldMatrix(true, false);
      const shape = c.shape as unknown as { radius: number };
      const full = shape.radius;
      const copies = new Map<number, VRMSpringBoneCollider>();
      for (const j of this.manager.joints) {
        if (!j.colliderGroups.some((g) => g.colliders.includes(c))) continue;
        if (j.child) j.child.getWorldPosition(tail);
        // A tip joint's virtual tail (three-vrm extends the bone by its own
        // direction); fitting against the bone origin would leave tips
        // resting inside a collider and pushed off their pose at idle.
        else tail.copy((j as unknown as { _initialLocalChildPosition: THREE.Vector3 })._initialLocalChildPosition).applyMatrix4(j.bone.matrixWorld);
        const reach = j.settings.hitRadius + 0.003 * this.scale;
        let r = full;
        for (let it = 0; it < 20; it++) {
          shape.radius = r;
          const d = c.shape.calculateCollision(c.colliderMatrix, tail, reach, p);
          if (d >= 0) break;
          r = Math.max(floor, r + d - 0.0005 * this.scale);
          if (r === floor) break;
        }
        shape.radius = full;
        if (r >= full) continue;
        // Round down to a 5 mm step so strands share copies.
        const key = Math.max(floor, Math.floor(r / bucket) * bucket);
        let copy = copies.get(key);
        if (!copy) {
          copy = new VRMSpringBoneCollider(cloneShape(c.shape, key));
          c.parent?.add(copy);
          copy.updateWorldMatrix(true, false);
          copies.set(key, copy);
          this.colliders.push(copy);
        }
        for (const g of j.colliderGroups) {
          const i = g.colliders.indexOf(c);
          if (i >= 0) g.colliders[i] = copy;
        }
      }
    }
    // Joint order depends on collider parents; let the manager re-sort.
    (this.manager as unknown as { _isSortedJointsDirty: boolean })._isSortedJointsDirty = true;
  }

  /** Put every joint back at rest (preset switch, tab return, teleport). */
  reset(): void {
    this.acc = 0;
    this.restAll();
    this.rootSeen = false;
    for (const g of this.gates) g.hold = null;
  }

  update(delta: number): void {
    if (!this.enabled || this.jointCount === 0) return;
    const pos = this.vrm.scene.getWorldPosition(new THREE.Vector3());
    const jumped = this.rootSeen && pos.distanceTo(this.lastRoot) > RESET_JUMP_M;
    this.lastRoot.copy(pos);
    this.rootSeen = true;
    if (delta > RESET_GAP_S || jumped) {
      this.acc = 0;
      this.restAll();
      for (const g of this.gates) g.hold = null;
      return;
    }
    this.acc += delta;
    let n = 0;
    while (this.acc >= PHYSICS_STEP && n < MAX_STEPS) {
      this.manager.update(PHYSICS_STEP);
      this.acc -= PHYSICS_STEP;
      n++;
    }
    if (n === MAX_STEPS) this.acc = 0;
    this.holdGated(delta, n > 0);
  }

  /**
   * Hold gated chains at rest after the step. Crossing the gate eases the hold
   * over GATE_EASE_S instead of snapping a swinging chain to rest (or releasing
   * it into a swing); a fully held chain is reset so it is released from rest.
   * Joints are in parent-first order, so each blend sees its parent's result.
   */
  private holdGated(delta: number, stepped: boolean): void {
    for (const g of this.gates) {
      const on = g.targets.some((t) => (t.mesh.morphTargetInfluences?.[t.index] ?? 0) > g.above);
      const goal = on ? 1 : 0;
      const step = delta / GATE_EASE_S;
      g.hold = g.hold === null ? goal : g.hold < goal ? Math.min(goal, g.hold + step) : Math.max(goal, g.hold - step);
      // No step ran: the bones still show last frame's blend; don't compound it.
      if (!stepped || g.hold === 0) continue;
      const w = g.hold * g.hold * (3 - 2 * g.hold);
      for (const j of g.joints) {
        if (w >= 1) { this.rest(j); continue; }
        const rest = this.modelled.get(j) ?? (j as unknown as { _initialLocalRotation: THREE.Quaternion })._initialLocalRotation;
        j.bone.quaternion.slerp(rest, w);
        j.bone.updateMatrix();
        j.bone.matrixWorld.multiplyMatrices(j.bone.parent ? j.bone.parent.matrixWorld : IDENTITY, j.bone.matrix);
      }
    }
  }

  dispose(): void {
    this.restAll();
    for (const c of this.colliders) c.removeFromParent();
    // three-vrm turns off matrixAutoUpdate on joint bones; give them back.
    for (const [bone, auto] of this.autoUpdate) bone.matrixAutoUpdate = auto;
  }
}

function cloneShape(shape: VRMSpringBoneCollider["shape"], radius: number) {
  if (shape instanceof VRMSpringBoneColliderShapeCapsule) {
    return new VRMSpringBoneColliderShapeCapsule({ offset: shape.offset.clone(), tail: shape.tail.clone(), radius });
  }
  const s = shape as VRMSpringBoneColliderShapeSphere;
  return new VRMSpringBoneColliderShapeSphere({ offset: s.offset.clone(), radius });
}

const SCALE_TMP = new THREE.Vector3();

/**
 * Attach profile physics to a loaded VRM. Call it after useLipSync so its frame
 * callback runs after vrm.update(). `resetKey` changing by value (e.g. the
 * wardrobe selection) snaps the joints back to rest.
 */
export function useProfilePhysics(vrm: VRM, gltfJson: unknown, resetKey?: unknown): void {
  const profile = useMemo(() => readPhysicsProfile(gltfJson), [gltfJson]);
  const ref = useRef<ProfilePhysics | null>(null);
  // Built lazily on the first frame, after model setup has scaled the scene,
  // and rebuilt if that scale changes, so collider sizes match the rendered rig.
  useEffect(() => () => { ref.current?.dispose(); ref.current = null; }, [vrm, profile]);
  const key = JSON.stringify(resetKey ?? null);
  useEffect(() => { ref.current?.reset(); }, [key]);
  useFrame((_, delta) => {
    if (!profile) return;
    const k = vrm.scene.getWorldScale(SCALE_TMP).x || 1;
    let p = ref.current;
    if (p && Math.abs(k / p.scale - 1) > 0.01) { p.dispose(); p = ref.current = null; }
    if (!p) { ref.current = new ProfilePhysics(vrm, profile); return; }
    p.update(delta);
  });
}
