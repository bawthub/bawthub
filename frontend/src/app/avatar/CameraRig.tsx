import { useEffect, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
// @ts-expect-error — three-stdlib types not published separately
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { Preset } from "./types";

/** TASK-3504: a remembered view, kept per window and avatar model in localStorage. */
function readView(key: string | undefined): Pick<Preset, "pos" | "tgt"> | null {
  if (!key) return null;
  try {
    const v = JSON.parse(window.localStorage.getItem(key) ?? "null") as { pos?: number[]; tgt?: number[] } | null;
    if (v?.pos?.length === 3 && v.tgt?.length === 3) return { pos: v.pos as Preset["pos"], tgt: v.tgt as Preset["tgt"] };
  } catch {
    // No saved view.
  }
  return null;
}

export default function CameraRig({ preset, snap, onMove, rememberKey }: {
  preset: Preset;
  /** Save the user's zoom/pan/orbit here and start from it after a reload. */
  rememberKey?: string;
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
    // A remembered view wins over every preset change (the model's settings
    // load a preset just after mount, which used to throw the view away).
    const saved = readView(rememberKey);
    const goal = saved ?? preset;
    goalPos.current.set(...goal.pos);
    goalTgt.current.set(...goal.tgt);

    const shouldSnap = saved != null || firstMount.current || (snap !== undefined && snap !== prevSnap.current);
    prevSnap.current = snap;

    if (shouldSnap) {
      const start = goal;
      firstMount.current = false;
      camera.position.set(...start.pos);
      if (ctrlRef.current) {
        ctrlRef.current.target.set(...start.tgt);
        ctrlRef.current.update();
      }
      animating.current = false;
    } else {
      animating.current = true;
    }
  }, [preset, snap, camera, rememberKey]);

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
      // Default controls, so pose mode's rotation rings pause orbiting while dragged.
      makeDefault
      target={preset.tgt}
      enableDamping={false}
      minDistance={0.5}
      maxDistance={8}
      maxPolarAngle={Math.PI * 0.82}
      onStart={() => { animating.current = false; }}
      onEnd={() => {
        const c = ctrlRef.current;
        if (!rememberKey || !c) return;
        try {
          window.localStorage.setItem(rememberKey, JSON.stringify({
            pos: camera.position.toArray(), tgt: c.target.toArray(),
          }));
        } catch {
          // Not remembered.
        }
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
