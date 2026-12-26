import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { tuneEyeRange } from "../eyeRange";
import { BodyFollow, clipHeadCue, poseHead } from "../glance";
import { modelRoot, type Bones } from "./boneTurns";
import type { ConversationState } from "./CreatureMotion";
import type { MixinOffsets } from "./mixins";

/** Head + neck lift toward a camera above the face, radians (~46°). */
const HEAD_UP_LIMIT = 0.8;
/** How far a clip may drop the face below the camera, radians (~3°). Past that the raised eyes show white underneath. */
const HEAD_DROP_LIMIT = 0.05;
const MAX_NECK_YAW = (10 * Math.PI) / 180;
const MAX_HEAD_YAW = (15 * Math.PI) / 180;

const _Y = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _parent = new THREE.Quaternion();
const _r = new THREE.Quaternion();
const _twist = new THREE.Quaternion();

/** Clamp a bone's twist about vertical (swing-twist split), keeping its swing. */
function capYaw(node: THREE.Object3D | undefined, max: number): void {
  if (!node) return;
  const q = node.quaternion;
  const len = Math.hypot(q.y, q.w);
  if (len < 1e-6) return;
  const yaw = 2 * Math.atan2(q.y, q.w);
  const wrapped = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  if (Math.abs(wrapped) <= max) return;
  const capped = max * Math.sign(wrapped);
  // q = swing * twist; replace twist(yaw) with twist(capped).
  _twist.set(0, q.y / len, 0, q.w / len).invert();
  q.multiply(_twist).multiply(_q.setFromAxisAngle(_Y, capped));
}

export interface GazeFrame {
  now: number;
  dt: number;
  camera: THREE.Camera;
  state: ConversationState;
  /** The look-aways and glances playing. */
  mixin: MixinOffsets;
}

/** The living eyes: natural blinks, small gaze shifts, and a face that keeps to the camera. */
export class Gaze {
  readonly blink = { value: 0 };
  private blinkAt = 1.5;
  private blinkStart = -1;
  private doubleBlink = false;
  private readonly target = new THREE.Object3D();
  private readonly saccade = new THREE.Vector2();
  private nextSaccadeAt = 0.5;
  private readonly faceAim = new THREE.Vector2();
  private readonly bodyFollow = new BodyFollow();
  private readonly faceRotation = new THREE.Euler();

  constructor(private readonly vrm: VRM, private readonly bones: Bones, private readonly forward: THREE.Vector3, private readonly relaxed: boolean) {}

  /** How fast the clip turns the body (rad/s, signed). */
  get bodyTurn(): number { return this.bodyFollow.speed; }

  /** The head follows the camera here, rather than only the eyes. */
  get tracksFace(): boolean {
    return this.relaxed && !!this.bones.head && !!(this.bones.neck ?? this.bones.head).parent && !!this.vrm.lookAt;
  }

  /** Shift the eyes on the next frame, as when a thought starts. */
  shiftNow(now: number): void { this.nextSaccadeAt = now; }

  /** Keep the face toward the camera: cap how far neck and head turn sideways. */
  capHeadTurn(): void {
    capYaw(this.bones.neck, MAX_NECK_YAW);
    capYaw(this.bones.head, MAX_HEAD_YAW);
  }

  update(f: GazeFrame): void {
    this.tickBlink(f.now, f.state);
    this.aim(f);
  }

  private tickBlink(now: number, state: ConversationState): void {
    const DUR = 0.16;
    if (this.blinkStart < 0 && now >= this.blinkAt) {
      this.blinkStart = now;
      this.doubleBlink = Math.random() < 0.12;
    }
    if (this.blinkStart >= 0) {
      const p = (now - this.blinkStart) / DUR;
      if (p >= 1) {
        this.blink.value = 0;
        if (this.doubleBlink) {
          this.doubleBlink = false;
          this.blinkStart = now + 0.08;
        } else {
          this.blinkStart = -1;
          // People blink every 2-6 s, more while talking.
          const mean = state === "talking" ? 2.6 : 3.8;
          this.blinkAt = now + Math.min(8, 1.2 - Math.log(1 - Math.random()) * (mean - 1.2));
        }
      } else {
        this.blink.value = p < 0 ? 0 : Math.sin(Math.max(0, p) * Math.PI);
      }
    }
  }

  /** Turn the head toward the camera, leaving it where the eyes can still reach (TASK-3454). */
  private turnFace(eye: THREE.Vector3, { camera, dt, mixin: m }: GazeFrame): void {
    const { neck } = this.bones;
    const head = this.bones.head!;
    // Use this frame's torso, not the raw neck (which still carries the
    // preceding camera correction). Measure from eye level, not the skull pivot.
    (neck ?? head).parent!.getWorldQuaternion(_parent);
    const dir = camera.getWorldPosition(_v).sub(eye).applyQuaternion(_q.copy(_parent).invert());
    const f = this.forward.z;
    const reach = tuneEyeRange(this.vrm);
    // When the clip turns the body, the face goes with it and then settles
    // back on the viewer, rather than staying locked on the camera (TASK-3596).
    modelRoot(this.vrm).getWorldQuaternion(_r).invert().multiply(_parent);
    const follow = this.bodyFollow.update(2 * Math.atan2(_r.y, _r.w), dt);
    const yaw = poseHead(Math.atan2(f * dir.x, f * dir.z), clipHeadCue(head.rotation.y + (neck?.rotation.y ?? 0)) + follow,
      m.yaw, this.faceAim.x, dt, 0.74, reach.yaw);
    // A camera above the face is followed by lifting the head further than
    // a lowered one (TASK-3454): rolling the eyes up instead bares the
    // sclera under the iris and reads as a stare.
    const camPitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
    const nodded = Math.max(-HEAD_DROP_LIMIT, clipHeadCue(-f * (head.rotation.x + (neck?.rotation.x ?? 0))));
    const pitch = poseHead(camPitch, nodded, m.pitch, this.faceAim.y, dt, camPitch > 0 ? HEAD_UP_LIMIT : 0.59, reach.pitch);
    this.faceAim.set(yaw, pitch);
    const roll = head.rotation.z + (neck?.rotation.z ?? 0);
    // Split a single rotation so combined yaw and pitch don't introduce roll.
    head.quaternion.setFromEuler(this.faceRotation.set(-f * pitch, yaw, roll, "YXZ"));
    if (neck) {
      neck.quaternion.identity().slerp(head.quaternion, 0.3);
      head.quaternion.premultiply(_q.copy(neck.quaternion).invert());
    }
  }

  /** The eyes aim at the camera, with small natural shifts and the glance mix-ins, on every rig. */
  private aim(f: GazeFrame): void {
    const { now, camera, state, mixin } = f;
    const look = this.vrm.lookAt;
    const eye = this.tracksFace ? _a : null;
    if (eye) {
      const l = this.vrm.humanoid.getRawBoneNode("leftEye");
      const r = this.vrm.humanoid.getRawBoneNode("rightEye");
      if (l && r) l.getWorldPosition(eye).lerp(r.getWorldPosition(_b), 0.5);
      else look!.getLookAtWorldPosition(eye);
      this.turnFace(eye, f);
    }
    if (now >= this.nextSaccadeAt) {
      const thinking = state === "thinking";
      const r = thinking ? 0.1 : 0.035;
      this.saccade.set((Math.random() * 2 - 1) * r, (Math.random() * 2 - 1) * r * 0.6);
      this.nextSaccadeAt = now + (thinking ? 0.6 + Math.random() * 1.2 : 0.4 + Math.random() * 2.2);
      // A big gaze shift often comes with a blink.
      if (!thinking && Math.random() < 0.15 && this.blinkStart < 0) this.blinkAt = now;
    }
    const target = camera.getWorldPosition(this.target.position);
    const dist = (eye ? target.distanceTo(eye) : target.length()) || 1;
    // A followed face turns its eyes the whole glance (the model's left is the
    // viewer's right). Creatures keep their own tuned amount and side.
    const x = this.saccade.x + (mixin.yaw + mixin.eyeYaw) * (eye ? 1 : -0.9 * this.forward.z);
    const y = this.saccade.y + (mixin.pitch + mixin.eyePitch) * (eye ? 1 : 0.9);
    target.add(_v.set(x, y, 0).multiplyScalar(dist).applyQuaternion(camera.quaternion));
    if (eye) {
      // three-vrm's lookAt reads raw head.matrixWorld directly. Refresh just
      // that chain before it compares this frame's target to the head pose.
      this.vrm.humanoid.update();
      this.vrm.humanoid.getRawBoneNode("head")?.updateWorldMatrix(true, false);
      // A distant target encodes a direction independently of the rig's lookAt offset.
      const dir = _v.copy(target).sub(eye).normalize();
      look!.getLookAtWorldPosition(target).addScaledVector(dir, 10);
    }
    this.target.updateMatrixWorld();
    if (look && look.target !== this.target) look.target = this.target;
  }
}
