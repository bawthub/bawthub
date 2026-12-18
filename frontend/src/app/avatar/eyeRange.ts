import { VRMLookAtBoneApplier, type VRM } from "@pixiv/three-vrm";

const tuned = new WeakSet<object>();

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
 */
export function tuneEyeRange(vrm: VRM): void {
  const applier = vrm.lookAt?.applier;
  if (!(applier instanceof VRMLookAtBoneApplier) || tuned.has(applier)) return;
  tuned.add(applier);
  for (const map of [applier.rangeMapHorizontalInner, applier.rangeMapHorizontalOuter,
    applier.rangeMapVerticalDown, applier.rangeMapVerticalUp]) {
    if (map.outputScale > 0 && map.outputScale < map.inputMaxValue) map.inputMaxValue = map.outputScale;
  }
}
