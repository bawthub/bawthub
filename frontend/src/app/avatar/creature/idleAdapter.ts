import * as THREE from "three";
import { VRMHumanBoneParentMap, type VRM, type VRMHumanBoneName } from "@pixiv/three-vrm";
import { solveTwoBone } from "./footPlant";
import { SIDES } from "./boneTurns";
import { isVrm0 } from "./motionData";
import type { IdlePack } from "./privateIdles";

/**
 * TASK-4158: one library of idle clips for every human body, and a small file
 * per model that says how that body differs. The clips are never copied: each
 * one is fitted to the model the first time it plays.
 */
export interface IdleAdapter {
  /** The library this model plays, by file name. */
  base: string;
  /** Clips this body can't do, by name. */
  skipClips: ReadonlySet<string>;
  /** Bones the clips must leave alone on this model. */
  skipBones: ReadonlySet<string>;
  /** Extra room between the resting hands and the body or clothes, × hip width. */
  handRoom: number;
}

const NAME = /^[\w.-]{1,40}$/;
const BASE = /^[A-Za-z0-9][\w.-]{0,127}$/;
export const HAND_ROOM_MAX = 0.5;

const names = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 128 && v.every(s => typeof s === "string" && NAME.test(s));

/** A model's adapter file, or null when it isn't a valid one. */
export function readIdleAdapter(value: unknown): IdleAdapter | null {
  const v = value as { adapter?: unknown; base?: unknown; skipClips?: unknown; skipBones?: unknown; handRoom?: unknown } | null;
  if (v?.adapter !== 1 || typeof v.base !== "string" || !BASE.test(v.base)) return null;
  const { skipClips = [], skipBones = [], handRoom = 0 } = v;
  if (!names(skipClips) || !names(skipBones) || skipBones.includes("hips")) return null;
  if (typeof handRoom !== "number" || !(handRoom >= 0 && handRoom <= HAND_ROOM_MAX)) return null;
  return { base: v.base, skipClips: new Set(skipClips), skipBones: new Set(skipBones), handRoom };
}

const RIG_BONES = ["hips", "leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot"] as const;
/** Where the hips and leg joints rest (metres, facing +Z). A library carries its source model's. */
export type IdleRig = Record<(typeof RIG_BONES)[number], readonly [number, number, number]>;

export function readIdleRig(value: unknown): IdleRig | null {
  const v = value as Partial<Record<string, unknown>> | null | undefined;
  return v && RIG_BONES.every(b => Array.isArray(v[b]) && (v[b] as unknown[]).length === 3 && (v[b] as unknown[]).every(Number.isFinite))
    && (v.hips as number[])[1] - (v.leftFoot as number[])[1] > 0.01 ? v as IdleRig : null;
}

/** This model's own joints at rest; `origin` is where its hips rest. Null without full legs. */
export function idleRigOf(vrm: VRM, origin: THREE.Vector3): IdleRig | null {
  const sign = isVrm0(vrm) ? -1 : 1;
  const hips = vrm.humanoid.getNormalizedBoneNode("hips");
  const rig: Record<string, [number, number, number]> = {};
  for (const bone of RIG_BONES) {
    const p = origin.clone();
    // Normalized bones rest unturned, so the offsets simply add up.
    for (let n: THREE.Object3D | null = vrm.humanoid.getNormalizedBoneNode(bone); n !== hips; n = n.parent) {
      if (!n) return null;
      p.add(n.position);
    }
    rig[bone] = [sign * p.x, p.y, sign * p.z];
  }
  return readIdleRig(rig);
}

/** Closer than this on every joint, two rigs are the same body (metres). */
const SAME_RIG = 0.0005;
const sameRig = (a: IdleRig, b: IdleRig) => RIG_BONES.every(k => a[k].every((v, i) => Math.abs(v - b[k][i]) < SAME_RIG));

const _forward = new THREE.Vector3(0, 0, 1);
const vec = (p: readonly [number, number, number]) => new THREE.Vector3(...p);

/**
 * Stand a clip's feet where this body would put them: the foot's travel and the
 * hips' travel both grow with the height of the hips over the ankles, each foot
 * keeps its turn on the floor, and the knees bend to suit.
 */
class LegFit {
  readonly scale: number;
  private readonly hips = new THREE.Object3D();
  private readonly legs: { bones: VRMHumanBoneName[]; nodes: THREE.Object3D[]; source: THREE.Vector3[]; ankle: THREE.Vector3; rest: THREE.Vector3 }[];
  private readonly hipsAt: { source: THREE.Vector3; target: THREE.Vector3 };

  constructor(source: IdleRig, target: IdleRig) {
    this.scale = (target.hips[1] - target.leftFoot[1]) / (source.hips[1] - source.leftFoot[1]);
    this.hipsAt = { source: vec(source.hips), target: vec(target.hips) };
    this.legs = SIDES.map(side => {
      const bones = [`${side}UpperLeg`, `${side}LowerLeg`, `${side}Foot`] as const;
      const chain = ["hips", ...bones] as const;
      const nodes = bones.map((bone, i) => {
        const node = new THREE.Object3D();
        node.position.copy(vec(target[bone])).sub(vec(target[chain[i]]));
        return node;
      });
      this.hips.add(nodes[0].add(nodes[1].add(nodes[2])));
      return {
        bones: [...bones], nodes,
        source: bones.map((bone, i) => vec(source[bone]).sub(vec(source[chain[i]]))),
        ankle: vec(source[bones[2]]), rest: vec(target[bones[2]]),
      };
    });
  }

  /** Refit one frame. `pose` holds the clip's rotations and is updated; `shift` is its hips travel. */
  apply(pose: Map<VRMHumanBoneName, THREE.Quaternion>, shift: THREE.Vector3): void {
    const turn = pose.get("hips")!;
    const at = new THREE.Vector3(), world = new THREE.Quaternion(), foot = new THREE.Quaternion();
    this.hips.quaternion.copy(turn);
    this.hips.position.copy(this.hipsAt.target).addScaledVector(shift, this.scale);
    for (const leg of this.legs) {
      const [upper, lower, end] = leg.nodes;
      // Where the clip put the ankle on its own body.
      at.copy(this.hipsAt.source).add(shift);
      world.copy(turn);
      leg.source.forEach((offset, i) => {
        at.add(offset.clone().applyQuaternion(world));
        const q = pose.get(leg.bones[i])!;
        world.multiply(q);
        leg.nodes[i].quaternion.copy(q);
      });
      foot.copy(world);
      at.sub(leg.ankle).multiplyScalar(this.scale).add(leg.rest);
      this.hips.updateMatrixWorld(true);
      solveTwoBone(upper, lower, end, at, _forward);
      end.quaternion.copy(lower.getWorldQuaternion(world).invert().multiply(foot));
      leg.bones.forEach((bone, i) => pose.get(bone)!.copy(leg.nodes[i].quaternion));
    }
    shift.multiplyScalar(this.scale);
  }
}

/**
 * The library as this model plays it. Clip ids, order and how each clip is
 * rated don't change, so votes and tuning keep pointing at the same clips. A
 * body with the library's own proportions gets its exact samples.
 */
export function adaptIdles(pack: IdlePack, adapter: IdleAdapter, vrm: VRM, origin: THREE.Vector3): IdlePack | null {
  const has = (bone: VRMHumanBoneName) => !!vrm.humanoid.getNormalizedBoneNode(bone);
  const clips = pack.clips.filter(c => !adapter.skipClips.has(c.id.replace(/^pidle-/, "")));
  const bones = pack.bones.filter(b => has(b) && !adapter.skipBones.has(b));
  if (!clips.length || !bones.includes("hips")) return null;
  const target = idleRigOf(vrm, origin);
  const canFit = pack.rig && target && RIG_BONES.every(b => bones.includes(b));
  const legs = canFit && !sameRig(pack.rig!, target) ? new LegFit(pack.rig!, target) : null;
  // A joint this rig lacks hands its turn on to the joints below it.
  const above = bones.map(bone => {
    const chain: number[] = [];
    for (let p = VRMHumanBoneParentMap[bone]; p && !bones.includes(p); p = VRMHumanBoneParentMap[p]) {
      const i = pack.bones.indexOf(p);
      if (i >= 0 && !has(p)) chain.unshift(i);
    }
    return chain;
  });
  const same = bones.length === pack.bones.length;
  const stride = bones.length * 4 + 3;

  const fit = (data: Int16Array): Int16Array => {
    if (same && !legs) return data;
    const frames = data.length / pack.stride;
    const result = new Int16Array(frames * stride);
    const pose = new Map(bones.map(b => [b, new THREE.Quaternion()]));
    const q = new THREE.Quaternion(), shift = new THREE.Vector3();
    const read = (at: number, into: THREE.Quaternion) => into.fromArray(data, at).normalize();
    for (let f = 0; f < frames; f++) {
      const row = f * pack.stride;
      bones.forEach((bone, b) => {
        const into = pose.get(bone)!.identity();
        for (const i of above[b]) into.multiply(read(row + i * 4, q));
        into.multiply(read(row + pack.bones.indexOf(bone) * 4, q));
      });
      shift.fromArray(data, row + pack.stride - 3).divideScalar(32767);
      legs?.apply(pose, shift);
      bones.forEach((bone, b) => pose.get(bone)!.toArray().forEach((v, k) => { result[f * stride + b * 4 + k] = Math.round(v * 32767); }));
      shift.toArray().forEach((v, k) => { result[f * stride + stride - 3 + k] = Math.round(THREE.MathUtils.clamp(v, -1, 1) * 32767); });
    }
    return result;
  };

  return {
    ...pack, bones, stride, handRoom: adapter.handRoom,
    clips: clips.map(clip => {
      let fitted: Int16Array | undefined;
      return { ...clip, get data() { return (fitted ??= fit(clip.data)); } };
    }),
  };
}
