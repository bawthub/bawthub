import { useEffect, useRef, type RefObject } from "react";
import type * as THREE from "three";
import { useFrame } from "@react-three/fiber";

/**
 * Says when the model can really be seen. A loaded model stays hidden until its
 * look, pose and place are ready, and its first drawing can take seconds while
 * the shaders compile, so "loaded" is far too early to drop the loader.
 * Mount it with each load; `onDrawn(false)` when it goes away.
 */
export default function FirstDraw({ model, onDrawn }: {
  /** The group the model is drawn in; it and the model inside are both hidden until ready. */
  model: RefObject<THREE.Object3D | null>;
  onDrawn: (drawn: boolean) => void;
}) {
  const step = useRef<"hidden" | "drawing" | "drawn">("hidden");
  useEffect(() => () => onDrawn(false), [onDrawn]);
  // This runs before each drawing, so a model seen here has been drawn by the next one.
  useFrame(() => {
    if (step.current === "drawing") {
      step.current = "drawn";
      onDrawn(true);
    } else if (step.current === "hidden" && model.current?.visible && model.current.children.some((c) => c.visible)) {
      step.current = "drawing";
    }
  });
  return null;
}
