import * as THREE from "three";
import { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { MIXAMO_TO_VRM_BONE } from "@/lib/boneMapping";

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

/**
 * Retarget a Mixamo FBX animation clip for a VRM model.
 * Matches the official three-vrm loadMixamoAnimation.js approach exactly:
 * - Uses getWorldQuaternion() for rest-pose correction (full scene graph)
 * - Handles VRM 0.x coordinate-system flip (negate x,z quaternion components)
 * - Includes hip position tracks with height scaling
 *
 * @param mixamoRoot — the loaded Mixamo FBX (from FBXLoader)
 */
export function retargetMixamoClipForVRM(
  clip: THREE.AnimationClip,
  vrm: VRM,
  mixamoRoot: THREE.Object3D,
): THREE.AnimationClip {
  const tracks: THREE.KeyframeTrack[] = [];
  const restRotationInverse = new THREE.Quaternion();
  const parentRestWorldRotation = new THREE.Quaternion();
  const _quatA = new THREE.Quaternion();

  // Build mapping: Mixamo bone name → VRM normalized bone node name
  const mixamoBoneToVrmNode = new Map<string, string>();
  for (const [mixamoName, vrmBoneName] of Object.entries(MIXAMO_TO_VRM_BONE)) {
    const node = vrm.humanoid.getNormalizedBoneNode(vrmBoneName as VRMHumanBoneName);
    if (node) {
      mixamoBoneToVrmNode.set(mixamoName, node.name);
    }
  }

  // Hip height scaling for position tracks
  const motionHipsNode = mixamoRoot.getObjectByName("mixamorigHips")
    ?? mixamoRoot.getObjectByName("mixamorig:Hips");
  const motionHipsHeight = motionHipsNode?.position.y ?? 1;
  const vrmHipsNode = vrm.humanoid.getNormalizedBoneNode("hips" as VRMHumanBoneName);
  const vrmHipsHeight = vrmHipsNode ? Math.abs(vrmHipsNode.getWorldPosition(new THREE.Vector3()).y) : 1;
  const hipsPositionScale = vrmHipsHeight / motionHipsHeight;

  // VRM 0.x uses a different coordinate system — need to negate x,z
  const isVrm0 = (vrm.meta as unknown as Record<string, unknown>)?.metaVersion === "0";

  // Ensure world matrices are current
  mixamoRoot.updateWorldMatrix(true, true);

  clip.tracks.forEach((track) => {
    const trackSplitted = track.name.split(".");
    const mixamoRigName = trackSplitted[0];
    const propertyName = trackSplitted[1];

    // Strip mixamorig prefix to get canonical name for our mapping
    const mixamoName = mixamoRigName.replace(/^mixamorig:?/, "");
    const vrmNodeName = mixamoBoneToVrmNode.get(mixamoName);
    if (!vrmNodeName) return;

    // Find the actual bone node in the loaded FBX
    const mixamoRigNode = mixamoRoot.getObjectByName(mixamoRigName);
    if (!mixamoRigNode) return;

    // Get rest-pose world rotations (full scene graph, including Armature)
    mixamoRigNode.getWorldQuaternion(restRotationInverse).invert();
    if (mixamoRigNode.parent) {
      mixamoRigNode.parent.getWorldQuaternion(parentRestWorldRotation);
    } else {
      parentRestWorldRotation.identity();
    }

    if (track instanceof THREE.QuaternionKeyframeTrack) {
      // Apply rest-pose correction to each keyframe
      for (let i = 0; i < track.values.length; i += 4) {
        const slice = track.values.slice(i, i + 4);
        _quatA.fromArray(slice);

        // parentWorldRest × animQ × inverse(boneWorldRest)
        _quatA.premultiply(parentRestWorldRotation).multiply(restRotationInverse);

        _quatA.toArray(slice);
        for (let j = 0; j < 4; j++) {
          track.values[i + j] = slice[j];
        }
      }

      // Create new track with corrected values + VRM 0.x coord flip
      tracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${vrmNodeName}.${propertyName}`,
          track.times,
          track.values.map((v, i) => (isVrm0 && i % 2 === 0 ? -v : v)),
        ),
      );
    }
    // NOTE: hips POSITION tracks (root motion) are intentionally dropped so
    // clips play IN PLACE. Mixamo gestures/dances translate the hips up/down and
    // forward, which on a VRM drags the whole model out of frame (head off the
    // top, then it snaps back). The FBX/GLB path already strips all .position
    // tracks for the same reason — this keeps VRM at parity. Rotation-only clips
    // keep the model grounded and centered where the camera framed it.
    // (hipsPositionScale is retained for the diagnostic log below.)
  });

  console.log(`[VRM Retarget] ${clip.name}: ${tracks.length}/${clip.tracks.length} tracks (vrm0=${isVrm0}, hipsScale=${hipsPositionScale.toFixed(3)})`);
  return new THREE.AnimationClip("vrmAnimation", clip.duration, tracks);
}
