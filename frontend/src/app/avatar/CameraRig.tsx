import { useEffect, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
// @ts-expect-error — three-stdlib types not published separately
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { Preset } from "./types";

export default function CameraRig({ preset, snap, onMove, onPlaced, onUserView }: {
  preset: Preset;
  /** The user zoomed, panned or turned to this view. */
  onUserView?: (pos: Preset["pos"], tgt: Preset["tgt"]) => void;
  /** When this value changes (or on first mount), snap to the preset instantly instead of lerping. */
  snap?: number;
  onMove?: (pos: THREE.Vector3, tgt: THREE.Vector3) => void;
  /** True once the camera is at its starting view, false when the rig goes away. */
  onPlaced?: (placed: boolean) => void;
}) {
  const { camera } = useThree();
  const ctrlRef = useRef<OrbitControlsImpl>(null);
  const goalPos = useRef(new THREE.Vector3(...preset.pos));
  const goalTgt = useRef(new THREE.Vector3(...preset.tgt));
  const animating = useRef(false);
  const firstMount = useRef(true);
  const prevSnap = useRef(snap);
  /** Views reported to onUserView and not yet handed back as the preset. */
  const reported = useRef(new WeakSet<Preset["pos"]>());
  /** Where a press or wheel step began; null if it stopped a glide halfway. */
  const from = useRef<THREE.Vector3[] | null>(null);

  useEffect(() => {
    // Our own report coming back: the camera is there, or already further on
    // in a quick run of wheel steps, so don't pull it back.
    if (reported.current.delete(preset.pos)) return;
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

  // After the effect above, so the camera is already at its starting view.
  useEffect(() => {
    onPlaced?.(true);
    return () => onPlaced?.(false);
  }, [onPlaced]);

  useFrame((_, delta) => {
    if (!animating.current || !ctrlRef.current) return;
    // A tenth of the way per 1/60 s, so the glide takes as long at any frame rate.
    const ease = 1 - Math.pow(0.9, Math.min(delta, 0.1) * 60);
    camera.position.lerp(goalPos.current, ease);
    ctrlRef.current.target.lerp(goalTgt.current, ease);
    ctrlRef.current.update();
    if (camera.position.distanceTo(goalPos.current) < 0.005
      && ctrlRef.current.target.distanceTo(goalTgt.current) < 0.005) animating.current = false;
  });

  return (
    <OrbitControls
      ref={ctrlRef}
      // Default controls, so pose mode's rotation rings pause orbiting while dragged.
      makeDefault
      target={preset.tgt}
      enableDamping={false}
      minDistance={0.5}
      // A tall model in a short gap can need more than the usual reach.
      maxDistance={Math.max(8, new THREE.Vector3(...preset.pos).distanceTo(new THREE.Vector3(...preset.tgt)) + 0.01)}
      maxPolarAngle={Math.PI * 0.82}
      onStart={() => {
        from.current = animating.current || !ctrlRef.current ? null : [camera.position.clone(), ctrlRef.current.target.clone()];
        animating.current = false;
      }}
      onEnd={() => {
        const c = ctrlRef.current;
        if (!c || !onUserView) return;
        // A click that moved nothing leaves the picked framing alone.
        if (from.current?.[0].equals(camera.position) && from.current[1].equals(c.target)) return;
        const pos = camera.position.toArray();
        reported.current.add(pos);
        onUserView(pos, c.target.toArray());
      }}
      onChange={() => { if (ctrlRef.current) onMove?.(camera.position, ctrlRef.current.target); }}
      mouseButtons={{
        LEFT:   THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT:  THREE.MOUSE.PAN,
      }}
    />
  );
}
