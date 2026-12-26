import * as THREE from "three";

/**
 * Extract rest-pose quaternions from a skeleton (keyed by bone name).
 * Call BEFORE any animation is applied.
 */
export function extractRestPoses(root: THREE.Object3D, stripPrefix = ""): Map<string, THREE.Quaternion> {
  const poses = new Map<string, THREE.Quaternion>();
  root.traverse((child) => {
    if ((child as THREE.Bone).isBone && child.name) {
      const name = stripPrefix ? child.name.replace(new RegExp(`^${stripPrefix}`), "") : child.name;
      poses.set(name, child.quaternion.clone());
    }
  });
  return poses;
}

/**
 * Retarget animation clip tracks from Mixamo bone names to model bone names.
 * Drops tracks that have no mapping (e.g. HeadTop_End, Thumb4 end bones).
 */
export function retargetAnimationClip(
  clip: THREE.AnimationClip,
  retargetMap: Map<string, string>,
  sourceRestPoses: Map<string, THREE.Quaternion> = new Map(),
  targetRestPoses: Map<string, THREE.Quaternion> = new Map(),
): THREE.AnimationClip {
  if (retargetMap.size === 0) return clip;

  const mapped: string[] = [];
  const dropped: string[] = [];
  const corrected: string[] = [];
  const tempQ = new THREE.Quaternion();
  const invSourceRest = new THREE.Quaternion();

  clip.tracks = clip.tracks.filter((track) => {
    const dotIdx = track.name.indexOf(".");
    if (dotIdx === -1) return true;
    const boneName = track.name.substring(0, dotIdx);
    const property = track.name.substring(dotIdx);

    // Strip mixamorig prefix to get the canonical Mixamo bone name
    const mixamoName = boneName.replace(/^mixamorig:?/, "");

    const targetBone = retargetMap.get(mixamoName);
    if (!targetBone) {
      dropped.push(mixamoName);
      return false;
    }

    // Rename track to target bone
    track.name = targetBone + property;
    mapped.push(`${mixamoName} → ${targetBone}`);

    // Apply rest-pose correction for quaternion tracks
    if (property === ".quaternion") {
      const sourceRest = sourceRestPoses.get(mixamoName);
      const targetRest = targetRestPoses.get(targetBone);

      if (sourceRest && targetRest) {
        invSourceRest.copy(sourceRest).invert();
        const values = track.values;

        for (let i = 0; i < values.length; i += 4) {
          // sourceAnimQ = keyframe quaternion (absolute, in Mixamo rest space)
          tempQ.set(values[i], values[i + 1], values[i + 2], values[i + 3]);
          // delta = inverse(sourceRest) * sourceAnimQ
          tempQ.premultiply(invSourceRest);
          // correctedQ = targetRest * delta
          tempQ.premultiply(targetRest);
          values[i] = tempQ.x;
          values[i + 1] = tempQ.y;
          values[i + 2] = tempQ.z;
          values[i + 3] = tempQ.w;
        }
        corrected.push(mixamoName);
      }
    }

    return true;
  });

  console.log(`[Retarget] Mapped: ${mapped.length}, Corrected: ${corrected.length}, Dropped: ${dropped.length}`);
  console.log("[Retarget] Dropped:", dropped);

  return clip;
}
