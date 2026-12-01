import React from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { useRef } from "react";

/**
 * Applies oscillating rotation to a bone for visual testing.
 * Uses renderPriority=999 to run AFTER model useFrame hooks,
 * so the wobble isn't overwritten by animation mixer updates.
 */
export default function BoneTestEffect({ boneTestRef }: { boneTestRef: React.MutableRefObject<{ boneName: string; active: boolean } | null> }) {
  const { scene } = useThree();
  const activeBoneRef = useRef<THREE.Object3D | null>(null);
  const prevBoneName = useRef<string | null>(null);
  const prevWobble = useRef(0);

  useFrame((state) => {
    const test = boneTestRef.current;
    const boneName = test?.active ? test.boneName : null;

    // Undo previous frame's wobble and clear when switching or stopping
    if (prevBoneName.current && prevBoneName.current !== boneName) {
      if (activeBoneRef.current) {
        activeBoneRef.current.rotation.z -= prevWobble.current;
      }
      activeBoneRef.current = null;
      prevWobble.current = 0;
      prevBoneName.current = null;
    }

    if (!boneName) return;

    // Find and cache the new bone
    if (!activeBoneRef.current || prevBoneName.current !== boneName) {
      let found: THREE.Object3D | null = null;
      scene.traverse((c) => {
        if (!found && (c as THREE.Bone).isBone && c.name === boneName) found = c;
      });
      activeBoneRef.current = found;
      prevWobble.current = 0;
      prevBoneName.current = boneName;
    }

    // Apply wobble: undo last frame's offset, apply new one
    if (activeBoneRef.current) {
      activeBoneRef.current.rotation.z -= prevWobble.current;
      const t = state.clock.getElapsedTime();
      const wobble = Math.sin(t * 3) * 0.4;
      activeBoneRef.current.rotation.z += wobble;
      prevWobble.current = wobble;
    }
  });

  return null;
}
