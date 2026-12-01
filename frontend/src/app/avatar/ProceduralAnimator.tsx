// SKUNKWORKS EXPERIMENT — not production code
// Core component that applies procedural bone poses inside the R3F render loop.
//
// This runs AFTER the AnimationMixer (useFrame priority 1) to layer
// programmatic poses on top of (or instead of) clip-based animations.

import { useEffect, useRef, useCallback } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import type { CanonicalBone, ProceduralPose, PoseState } from "./proceduralPose";
import { buildBoneResolver, computeBlendedPose } from "./proceduralPose";
import { POSE_LIBRARY } from "./poseLibrary";

// Expose pose control to window for live testing
declare global {
  interface Window {
    __POSE_SET__: (poseName: string) => void;
    __POSE_SEQUENCE__: (poseNames: string[], intervalMs?: number) => void;
    __POSE_CUSTOM__: (pose: ProceduralPose) => void;
    __POSE_LIST__: () => string[];
    __POSE_STOP__: () => void;
  }
}

export default function ProceduralAnimator() {
  const { scene } = useThree();

  // Resolved bone references (canonical name → THREE.Bone)
  const resolvedBonesRef = useRef<Map<CanonicalBone, THREE.Bone>>(new Map());
  // Rest pose quaternions for each resolved bone
  const restPoseRef = useRef<Map<CanonicalBone, THREE.Quaternion>>(new Map());
  // Current interpolation state
  const poseStateRef = useRef<PoseState>({
    current: null,
    previous: null,
    blendProgress: 1,
    blendStartTime: 0,
  });
  // Track the last applied deltas so we can UNDO them before applying new ones
  // (important when mixing with AnimationMixer)
  const lastAppliedRef = useRef<Map<CanonicalBone, THREE.Quaternion>>(new Map());
  // For sequence playback
  const sequenceRef = useRef<{ poses: string[]; index: number; timer: number | null }>({
    poses: [],
    index: 0,
    timer: null,
  });

  // ─── Resolve bones when the scene changes ────────────────────────
  useEffect(() => {
    if (!scene) return;

    const resolved = buildBoneResolver(scene);
    resolvedBonesRef.current = resolved;

    // Capture rest poses
    const rest = new Map<CanonicalBone, THREE.Quaternion>();
    for (const [name, bone] of resolved) {
      rest.set(name, bone.quaternion.clone());
    }
    restPoseRef.current = rest;

    console.log(
      `[ProceduralAnimator] Resolved ${resolved.size} bones:`,
      [...resolved.keys()].join(", "),
    );
  }, [scene]);

  // ─── Set pose function ───────────────────────────────────────────────────
  const setPose = useCallback((pose: ProceduralPose) => {
    const state = poseStateRef.current;
    state.previous = state.current;
    state.current = pose;
    state.blendProgress = 0;
    state.blendStartTime = performance.now() / 1000; // will be overridden by clock
    // Mark that blendStartTime needs to be set from the R3F clock
    state._needsClockSync = true;
  }, []);

  const setPoseByName = useCallback((name: string) => {
    const pose = POSE_LIBRARY[name];
    if (!pose) {
      console.warn(`[ProceduralAnimator] Unknown pose: "${name}". Available: ${Object.keys(POSE_LIBRARY).join(", ")}`);
      return;
    }
    setPose(pose);
  }, [setPose]);

  // ─── Expose controls to window ───────────────────────────────────────────
  useEffect(() => {
    window.__POSE_SET__ = setPoseByName;

    window.__POSE_CUSTOM__ = (pose: ProceduralPose) => {
      setPose(pose);
    };

    window.__POSE_LIST__ = () => {
      console.log("Available poses:", Object.keys(POSE_LIBRARY).join(", "));
      return Object.keys(POSE_LIBRARY);
    };

    window.__POSE_SEQUENCE__ = (poseNames: string[], intervalMs = 2000) => {
      // Clear existing sequence
      if (sequenceRef.current.timer) {
        clearInterval(sequenceRef.current.timer);
      }

      sequenceRef.current.poses = poseNames;
      sequenceRef.current.index = 0;

      // Play first pose immediately
      setPoseByName(poseNames[0]);

      // Set up interval for remaining poses
      sequenceRef.current.timer = window.setInterval(() => {
        const seq = sequenceRef.current;
        seq.index = (seq.index + 1) % seq.poses.length;
        setPoseByName(seq.poses[seq.index]);
      }, intervalMs);

      console.log(`[ProceduralAnimator] Playing sequence: ${poseNames.join(" → ")} (${intervalMs}ms interval)`);
    };

    window.__POSE_STOP__ = () => {
      if (sequenceRef.current.timer) {
        clearInterval(sequenceRef.current.timer);
        sequenceRef.current.timer = null;
      }
      setPoseByName("neutral");
    };

    const seqAtMount = sequenceRef.current;
    return () => {
      if (seqAtMount.timer) {
        clearInterval(seqAtMount.timer);
      }
    };
  }, [setPose, setPoseByName]);

  // ─── Render loop — apply poses AFTER AnimationMixer ──────────────────────
  // Using renderPriority 1 to run after the default (0) where mixer.update lives
  useFrame((state) => {
    const poseState = poseStateRef.current;
    if (!poseState.current) return;

    const resolved = resolvedBonesRef.current;
    if (resolved.size === 0) return;

    // Sync blend start time from R3F clock on first frame
    if (poseState._needsClockSync) {
      poseState.blendStartTime = state.clock.getElapsedTime();
      delete poseState._needsClockSync;
    }

    const currentTime = state.clock.getElapsedTime();

    // Compute blended pose
    const blended = computeBlendedPose(poseState, currentTime);

    // Apply rotations
    for (const [canonicalName, deltaEuler] of blended) {
      const bone = resolved.get(canonicalName);
      if (!bone) continue;

      if (poseState.current.mode === "override") {
        // Override mode: set rotation directly (ignore mixer)
        const rest = restPoseRef.current.get(canonicalName);
        if (rest) {
          const deltaQ = new THREE.Quaternion().setFromEuler(deltaEuler);
          bone.quaternion.copy(rest).multiply(deltaQ);
        }
      } else {
        // Additive mode: apply delta ON TOP of current rotation (from mixer or idle)
        // Undo previous frame's delta first
        const prevDelta = lastAppliedRef.current.get(canonicalName);
        if (prevDelta) {
          bone.quaternion.multiply(prevDelta.clone().invert());
        }

        // Apply new delta
        const deltaQ = new THREE.Quaternion().setFromEuler(deltaEuler);
        bone.quaternion.multiply(deltaQ);
        lastAppliedRef.current.set(canonicalName, deltaQ.clone());
      }
    }

    // Clean up bones that were in lastApplied but aren't in current blend
    for (const [name, prevDelta] of lastAppliedRef.current) {
      if (!blended.has(name)) {
        const bone = resolved.get(name);
        if (bone) {
          bone.quaternion.multiply(prevDelta.clone().invert());
        }
        lastAppliedRef.current.delete(name);
      }
    }

    // Check if blend is complete
    const duration = poseState.current.blendDuration ?? 0.3;
    const elapsed = currentTime - poseState.blendStartTime;
    if (elapsed >= duration && poseState.blendProgress < 1) {
      poseState.blendProgress = 1;
    }
  }, 1); // priority 1 = runs after default useFrame hooks (priority 0)

  return null;
}
