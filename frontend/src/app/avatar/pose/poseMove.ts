/**
 * TASK-3511 / TASK-3753: moving a joint to a spot in pose mode. Every joint
 * moves on its own; only the hips carry the whole body.
 */
import * as THREE from "three";
import type { PoseBone } from "@/lib/avatarPoseAnimation";
import type { PoseDriver } from "./poseDriver";
import { IK_CHAINS, moveChain, setWorld, solveChain, solveTwoBone, turnsPelvis, turnToward } from "./poseIk";

const FEET: PoseBone[] = ["leftFoot", "rightFoot"];

/** Near enough to count as the same spot (metres). */
const SAME = 1e-3;

/**
 * A foot a move pulled off its spot, because the leg was too short to reach:
 * where it should stand and where it ended up, both in the hips' parent space.
 * The next move aims at `want` again while the foot is still at `got`, so
 * moving back (or one arrow nudge at a time) sets the foot down again instead
 * of leaving it in the air.
 */
const pulled = new WeakMap<THREE.Object3D, { want: THREE.Vector3; got: THREE.Vector3 }>();

/**
 * Begin moving `bone` (on her real joints); returns the step that carries it
 * to a world point. A wrist or ankle reaches there with two-bone IK (elbow or
 * knee follows). The hips move her whole body. The lower spine and the hip
 * joints turn the pelvis about the hips, which stay put, while her torso
 * keeps its angle; both leave the feet where they stood. Any other joint turns
 * the bones above it (moveChain), and a knee keeps its foot as near as it can
 * to where it stood.
 */
export function startMove(
  driver: Pick<PoseDriver, "joints" | "setHipsWorld">, bone: PoseBone,
): (target: THREE.Vector3) => void {
  const joints = driver.joints();
  const node = joints.get(bone);
  const hipsNode = joints.get("hips");
  const hipsQ = () => (hipsNode ? hipsNode.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion());
  const kneeHint = () => new THREE.Vector3(1, 0, 0).applyQuaternion(hipsQ());
  const planted = new Map<PoseBone, { at: THREE.Vector3; angle: THREE.Quaternion }>();
  const plantFeet = (feet: PoseBone[]) => {
    for (const foot of feet) {
      const n = joints.get(foot);
      if (n) planted.set(foot, { at: n.getWorldPosition(new THREE.Vector3()), angle: n.getWorldQuaternion(new THREE.Quaternion()) });
    }
  };
  const body = hipsNode?.parent;
  /** Plant both feet, one that was pulled up where it stood before. */
  const plantStance = () => {
    plantFeet(FEET);
    for (const [foot, stood] of planted) {
      const was = pulled.get(joints.get(foot)!);
      if (was && body && body.worldToLocal(stood.at.clone()).distanceTo(was.got) < SAME) {
        stood.at.copy(body.localToWorld(was.want.clone()));
      }
    }
  };
  const replant = () => {
    for (const [foot, { at, angle }] of planted) {
      const chain = IK_CHAINS[foot];
      const upper = chain && joints.get(chain[0]), lower = chain && joints.get(chain[1]), end = joints.get(foot);
      if (!upper || !lower || !end) continue;
      solveTwoBone(upper, lower, end, at, kneeHint());
      setWorld(end, angle);
      const got = end.getWorldPosition(new THREE.Vector3());
      if (body && got.distanceTo(at) > SAME) pulled.set(end, { want: body.worldToLocal(at.clone()), got: body.worldToLocal(got) });
      else pulled.delete(end);
    }
  };
  if (!node) return () => {};
  if (bone === "hips") {
    plantStance();
    return (target) => { driver.setHipsWorld(target); replant(); };
  }
  if (turnsPelvis(bone)) {
    if (!hipsNode) return () => {};
    plantStance();
    const spine = joints.get("spine");
    const torso = spine?.getWorldQuaternion(new THREE.Quaternion());
    return (target) => {
      turnToward(hipsNode, node, target);
      if (spine && torso) setWorld(spine, torso);
      replant();
    };
  }
  const two = IK_CHAINS[bone];
  if (two) {
    const upper = joints.get(two[0]), lower = joints.get(two[1]);
    // A straight limb bends like a knee (about her left-right axis) or an elbow (about her up axis).
    const hint = () => (bone.endsWith("Foot") ? kneeHint() : new THREE.Vector3(0, 1, 0).applyQuaternion(hipsQ()));
    return (target) => { if (upper && lower) solveTwoBone(upper, lower, node, target, hint()); };
  }
  const chain = moveChain(bone, (b) => joints.has(b)).map((b) => joints.get(b)!);
  const foot = bone === "leftLowerLeg" ? "leftFoot" : bone === "rightLowerLeg" ? "rightFoot" : null;
  if (foot) plantFeet([foot]);
  return (target) => {
    solveChain(chain, node, target);
    // The shin points back at where the foot stood. Swinging the knee sideways
    // leaves the foot there; pushing it forward or back slides the foot only as
    // far as the shin's length asks (re-reaching it would undo the knee's move).
    const end = foot && joints.get(foot), stood = foot && planted.get(foot);
    if (end && stood) { solveChain([node], end, stood.at); setWorld(end, stood.angle); }
  };
}
