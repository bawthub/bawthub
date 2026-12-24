"use client";

import { useLayoutEffect, useRef } from "react";
import type * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";

/**
 * TASK-3889: let a closed 3D view leave memory.
 *
 * three.js keeps one small lighting table (DFG_LUT) for the whole page, and
 * every renderer adds a "dispose" listener to it that it never takes off. The
 * table therefore holds each closed renderer, its canvas and the model it drew:
 * one more whole avatar in memory per switch, until a phone kills the page.
 * Disposing the table drops those listeners. A view that is still open uploads
 * its 16x16 pixels again on the next frame.
 */
let sharedTable: THREE.Texture | null = null;

/** The page-wide table, read from any drawn material that uses it. */
export function findSharedTable(gl: Pick<THREE.WebGLRenderer, "properties">, scene: THREE.Object3D): THREE.Texture | null {
  let found: THREE.Texture | null = null;
  scene.traverse((obj) => {
    if (found) return;
    const material = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    for (const m of Array.isArray(material) ? material : [material]) {
      if (!m || !gl.properties.has(m)) continue;
      const props = gl.properties.get(m) as { uniforms?: Record<string, THREE.IUniform> };
      found ??= (props.uniforms?.dfgLUT?.value as THREE.Texture | undefined) ?? null;
    }
  });
  return found;
}

/** How often to look for the table, until it is found. */
const LOOK_EVERY_MS = 1000;
/** After React Three Fiber's own delayed teardown (500 ms), so a last frame
 *  can't attach the closed renderer again. */
const RELEASE_AFTER_MS = 1000;

/** Put one inside every Canvas. */
export default function RendererCleanup() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const lookedAt = useRef(-Infinity);
  useFrame(() => {
    const now = performance.now();
    if (sharedTable || now - lookedAt.current < LOOK_EVERY_MS) return;
    lookedAt.current = now;
    sharedTable = findSharedTable(gl, scene);
  });
  // Layout cleanup runs while the scene still has its meshes, for a view that
  // closed before the first look found anything.
  useLayoutEffect(() => () => {
    sharedTable ??= findSharedTable(gl, scene);
    setTimeout(() => sharedTable?.dispose(), RELEASE_AFTER_MS);
  }, [gl, scene]);
  return null;
}
