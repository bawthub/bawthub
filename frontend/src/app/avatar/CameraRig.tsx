import { useEffect, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
// @ts-expect-error — three-stdlib types not published separately
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { Preset } from "./types";

export default function CameraRig({ preset, snap, onMove }: {
  preset: Preset;
  /** When this value changes (or on first mount), snap to the preset instantly instead of lerping. */
  snap?: number;
  onMove?: (pos: THREE.Vector3, tgt: THREE.Vector3) => void;
}) {
  const { camera } = useThree();
  const ctrlRef = useRef<OrbitControlsImpl>(null);
  const goalPos = useRef(new THREE.Vector3(...preset.pos));
  const goalTgt = useRef(new THREE.Vector3(...preset.tgt));
  const animating = useRef(false);
  const firstMount = useRef(true);
  const prevSnap = useRef(snap);

  useEffect(() => {
    goalPos.current.set(...preset.pos);
    goalTgt.current.set(...preset.tgt);

    const shouldSnap = firstMount.current || (snap !== undefined && snap !== prevSnap.current);
    prevSnap.current = snap;

    if (shouldSnap) {
      firstMount.current = false;
      camera.position.set(...preset.pos);
      if (ctrlRef.current) {
        ctrlRef.current.target.set(...preset.tgt);
        ctrlRef.current.update();
      }
      animating.current = false;
    } else {
      animating.current = true;
    }
  }, [preset, snap, camera]);

  useFrame(() => {
    if (!animating.current || !ctrlRef.current) return;
    camera.position.lerp(goalPos.current, 0.1);
    ctrlRef.current.target.lerp(goalTgt.current, 0.1);
    ctrlRef.current.update();
    if (camera.position.distanceTo(goalPos.current) < 0.005) animating.current = false;
  });

  return (
    <OrbitControls
      ref={ctrlRef}
      target={preset.tgt}
      enableDamping={false}
      minDistance={0.5}
      maxDistance={8}
      maxPolarAngle={Math.PI * 0.82}
      onStart={() => { animating.current = false; }}
      onChange={() => { if (ctrlRef.current) onMove?.(camera.position, ctrlRef.current.target); }}
      mouseButtons={{
        LEFT:   THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT:  THREE.MOUSE.PAN,
      }}
    />
  );
}
