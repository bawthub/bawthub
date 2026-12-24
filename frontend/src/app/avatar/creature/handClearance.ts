import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import * as THREE from "three";

/**
 * Keeps a creature's hanging hands out of its own legs (TASK-3942). Its arms
 * keep their own pose while an idle leans the hips or swings a leg out, and
 * the leg then comes up under the hand. Points of the hip and leg skin, carried
 * by their bones, say where the leg is now; the arm swings out at the
 * shoulder just far enough for the hand's skin to clear them.
 */

/** Spacing of the skin points, and how far around each one the skin is taken to reach (× leg length). */
const CELL = 0.035;
const REACH = 0.05;
/** Most an arm swings out (rad), how fast it opens (rad/s), and how it eases back in (1/s). */
const MAX = 0.5;
const OPEN_RATE = 1.2;
const CLOSE_RATE = 2.5;

const SIDES = ["left", "right"] as const;
type Side = (typeof SIDES)[number];
/** A skin point, in the space of the bone that carries it. */
interface SkinPoint { bone: THREE.Object3D; at: THREE.Vector3 }

const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _shoulder = new THREE.Vector3();
const _hip = new THREE.Vector3();
const _p = new THREE.Vector3();

export class HandClearance {
  private readonly body: Record<Side, SkinPoint[]> = { left: [], right: [] };
  private readonly hand: Record<Side, SkinPoint[]> = { left: [], right: [] };
  private readonly swing = { left: 0, right: 0 };
  private readonly legLength: number = 0;
  private started = false;

  /** Reads the skin once; the model must be in its rest pose. */
  constructor(private readonly vrm: VRM) {
    const h = vrm.humanoid;
    const node = (name: string) => h.getNormalizedBoneNode(name as VRMHumanBoneName);
    vrm.scene.updateMatrixWorld(true);
    const at = (name: string) => node(name)?.getWorldPosition(new THREE.Vector3());
    const hip = at("leftUpperLeg"), knee = at("leftLowerLeg"), foot = at("leftFoot");
    if (!hip || !knee || !foot) return;
    this.legLength = hip.distanceTo(knee) + knee.distanceTo(foot);
    const carriers = new Map<THREE.Object3D, { bone: THREE.Object3D; into: SkinPoint[][] }>();
    const carry = (name: string, ...into: SkinPoint[][]) => {
      const raw = h.getRawBoneNode(name as VRMHumanBoneName), bone = node(name);
      if (raw && bone) carriers.set(raw, { bone, into });
    };
    carry("hips", this.body.left, this.body.right);
    for (const s of SIDES) {
      for (const b of ["UpperLeg", "LowerLeg"]) carry(s + b, this.body[s]);
      for (const f of ["Hand", ...["Thumb", "Index", "Middle", "Ring", "Little"].flatMap((d) => ["Metacarpal", "Proximal", "Intermediate", "Distal"].map((j) => d + j))]) carry(s + f, this.hand[s]);
    }
    const cell = CELL * this.legLength, seen = new Set<string>();
    vrm.scene.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isSkinnedMesh || !mesh.visible) return;
      // Fur and lash cards stand off the skin and may overlap freely.
      if ([mesh.material].flat().every((m) => m.transparent || m.alphaTest > 0)) return;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      if (!position || !skinIndex || !skinWeight) return;
      const by = mesh.skeleton.bones.map((b) => carriers.get(b));
      for (let i = 0; i < position.count; i++) {
        let best = 0;
        for (let c = 1; c < 4; c++) if (skinWeight.getComponent(i, c) > skinWeight.getComponent(i, best)) best = c;
        const to = by[skinIndex.getComponent(i, best)];
        if (!to) continue;
        const p = to.bone.worldToLocal(mesh.localToWorld(mesh.getVertexPosition(i, new THREE.Vector3())));
        const key = `${to.bone.id}:${Math.round(p.x / cell)},${Math.round(p.y / cell)},${Math.round(p.z / cell)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        for (const list of to.into) list.push({ bone: to.bone, at: p });
      }
    });
  }

  /** Call once the arms and legs have this frame's pose. */
  update(dt: number): void {
    const h = this.vrm.humanoid, root = h.normalizedHumanBonesRoot, reach = REACH * this.legLength;
    const legs = SIDES.map((s) => h.getNormalizedBoneNode(`${s}UpperLeg`));
    if (!legs[0] || !legs[1] || !this.body.left.length || !this.hand.left.length) return;
    root.updateWorldMatrix(true, true);
    _inv.copy(root.matrixWorld).invert();
    const mid = (legs[0].getWorldPosition(_hip).applyMatrix4(_inv).x + legs[1].getWorldPosition(_p).applyMatrix4(_inv).x) / 2;
    SIDES.forEach((s, k) => {
      const arm = h.getNormalizedBoneNode(`${s}UpperArm`), wrist = h.getNormalizedBoneNode(`${s}Hand`);
      if (!arm?.parent || !wrist) return;
      legs[k]!.getWorldPosition(_hip).applyMatrix4(_inv);
      const out = Math.sign(_hip.x - mid);
      arm.getWorldPosition(_shoulder).applyMatrix4(_inv);
      // Only a hanging hand: one raised to gesture passes in front of the body.
      const up = (wrist.getWorldPosition(_p).applyMatrix4(_inv).y - _hip.y) / this.legLength;
      const hanging = 1 - THREE.MathUtils.smoothstep(up, 0.3, 0.6);
      let angle = 0;
      if (hanging > 0) {
        const hand = this.place(this.hand[s]);
        const skin = this.near(this.place(this.body[s]), hand, out, reach);
        for (let i = 0; i < hand.length; i += 3) {
          const x = hand[i], y = hand[i + 1], z = hand[i + 2];
          let edge = -Infinity;
          for (let j = 0; j < skin.length; j += 3) {
            const dy = skin[j + 1] - y, dz = skin[j + 2] - z, d = dy * dy + dz * dz;
            if (d < reach * reach) edge = Math.max(edge, out * skin[j] - reach + Math.sqrt(reach * reach - d));
          }
          const over = edge - out * x, drop = _shoulder.y - y;
          if (over > 0 && drop > reach) angle = Math.max(angle, Math.atan2(over, drop));
        }
      }
      const prev = this.swing[s], want = Math.min(MAX, angle) * hanging;
      this.swing[s] = !this.started ? want
        : want > prev ? Math.min(want, prev + OPEN_RATE * dt) : want + (prev - want) * Math.exp(-dt * CLOSE_RATE);
      this.roll(arm, out * this.swing[s]);
    });
    this.started = true;
  }

  /** The points where their bones have them now, in the model's own frame. */
  private place(points: SkinPoint[]): Float32Array {
    const out = new Float32Array(points.length * 3);
    let bone: THREE.Object3D | null = null;
    points.forEach((p, i) => {
      if (p.bone !== bone) _m.multiplyMatrices(_inv, (bone = p.bone).matrixWorld);
      _p.copy(p.at).applyMatrix4(_m).toArray(out, i * 3);
    });
    return out;
  }

  /** The skin points that could be over any of the hand: beside it, and further out than its inner edge. */
  private near(skin: Float32Array, hand: Float32Array, out: number, reach: number): number[] {
    let y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, x0 = Infinity;
    for (let i = 0; i < hand.length; i += 3) {
      x0 = Math.min(x0, out * hand[i]);
      y0 = Math.min(y0, hand[i + 1]); y1 = Math.max(y1, hand[i + 1]);
      z0 = Math.min(z0, hand[i + 2]); z1 = Math.max(z1, hand[i + 2]);
    }
    const kept: number[] = [];
    for (let j = 0; j < skin.length; j += 3) {
      const y = skin[j + 1], z = skin[j + 2];
      if (out * skin[j] > x0 && y > y0 - reach && y < y1 + reach && z > z0 - reach && z < z1 + reach) kept.push(skin[j], y, z);
    }
    return kept;
  }

  /** Turn an arm about the model's front-to-back axis, so the hand moves out to the side. */
  private roll(arm: THREE.Object3D, angle: number): void {
    if (Math.abs(angle) < 1e-5) return;
    const root = this.vrm.humanoid.normalizedHumanBonesRoot;
    const parent = arm.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
    const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion())).applyQuaternion(parent);
    arm.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, angle));
  }
}
