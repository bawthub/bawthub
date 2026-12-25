import { Quaternion, Vector3 } from "three";
import { VRMLookAtBoneApplier, type VRM } from "@pixiv/three-vrm";
import type { EyeReach } from "./glance";

/** How far a model's eyes can turn to either side and up/down (radians). */
export interface EyeRange { yaw: EyeReach; pitch: EyeReach }

/** Blendshape eyes have weights for limits, not angles: assume an ordinary human range. */
const DEFAULT_RANGE: EyeRange = { yaw: { down: 0.2, up: 0.2 }, pitch: { down: 0.15, up: 0.15 } };

const tuned = new WeakMap<object, EyeRange>();

/**
 * Let bone-driven eyes turn 1:1 toward their target, up to the model's own
 * eye limit (TASK-3454).
 *
 * Almost every VRM ships the exporter default "90° of look → 10° of eye
 * turn", which three-vrm maps linearly. The head covers the first ~25° of a
 * camera above or beside the face, so the eyes then turn only 1/9 of the
 * remaining angle and land visibly below the lens. Setting the input range to
 * the output limit keeps each model's maximum eye rotation unchanged while
 * making the eyes actually reach it. Expression (blendshape) eyes map into a
 * 0–1 weight and are left as authored.
 *
 * On some rigs a positive pitch physically turns the eyes down, so looking up
 * was clamped by the model's (usually smaller) look-down limit. The actual
 * bone response is checked once and the vertical limits swapped to match.
 * Returns the range the eyes really have.
 */
export function tuneEyeRange(vrm: VRM): EyeRange {
  const applier = vrm.lookAt?.applier;
  if (!(applier instanceof VRMLookAtBoneApplier)) return DEFAULT_RANGE;
  const done = tuned.get(applier);
  if (done) return done;
  const rad = Math.PI / 180;
  const side = Math.min(applier.rangeMapHorizontalInner.outputScale, applier.rangeMapHorizontalOuter.outputScale) * rad;
  // Read before the swap below, while up and down still mean what the model says.
  const range: EyeRange = { yaw: { down: side, up: side }, pitch: {
    down: applier.rangeMapVerticalDown.outputScale * rad, up: applier.rangeMapVerticalUp.outputScale * rad } };
  tuned.set(applier, range);
  for (const map of [applier.rangeMapHorizontalInner, applier.rangeMapHorizontalOuter,
    applier.rangeMapVerticalDown, applier.rangeMapVerticalUp]) {
    if (map.outputScale > 0 && map.outputScale < map.inputMaxValue) map.inputMaxValue = map.outputScale;
  }
  if (positivePitchTurnsEyesDown(vrm, applier)) {
    const up = applier.rangeMapVerticalUp;
    applier.rangeMapVerticalUp = applier.rangeMapVerticalDown;
    applier.rangeMapVerticalDown = up;
  }
  return range;
}

const _q0 = new Quaternion();
const _q1 = new Quaternion();
const _hq = new Quaternion();
const _front = new Vector3();
const _up = new Vector3();

/** Apply a small positive pitch and see which way the eye's front actually moves. */
export function positivePitchTurnsEyesDown(vrm: VRM, applier: VRMLookAtBoneApplier): boolean {
  const eye = vrm.humanoid?.getRawBoneNode("leftEye") ?? vrm.humanoid?.getRawBoneNode("rightEye");
  const head = vrm.humanoid?.getRawBoneNode("head");
  const lookAt = vrm.lookAt;
  if (!eye || !head || !lookAt) return false;
  // applyYawPitch writes both raw and normalized eyes; humanoid.update() later
  // copies normalized onto raw, so both pairs are restored.
  const nodes = (["leftEye", "rightEye"] as const).flatMap((n) =>
    [vrm.humanoid.getRawBoneNode(n), vrm.humanoid.getNormalizedBoneNode(n)]).filter((x) => x != null);
  const saved = nodes.map((n) => n.quaternion.clone());
  applier.applyYawPitch(0, 0);
  eye.updateWorldMatrix(true, false);
  eye.getWorldQuaternion(_q0);
  applier.applyYawPitch(0, 4);
  eye.updateWorldMatrix(true, false);
  eye.getWorldQuaternion(_q1);
  nodes.forEach((n, i) => n.quaternion.copy(saved[i]));
  eye.updateWorldMatrix(true, false);
  // Face front in world: the lookAt's face-front axis in the head's frame.
  head.getWorldQuaternion(_hq);
  _front.copy(lookAt.faceFront).applyQuaternion(_hq);
  _up.set(0, 1, 0).applyQuaternion(_hq);
  const before = _front.dot(_up);
  _front.applyQuaternion(_q1.multiply(_q0.invert()));
  return _front.dot(_up) < before;
}
