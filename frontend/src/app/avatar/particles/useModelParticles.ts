import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { computeActions, readControlsSpec, resolveControlValues, type ControlValues } from "../modelControls";
import { applyColorActions, readParticlesSpec } from "./particleSpec";
import { EmitterRuntime } from "./particleRuntime";
import { createParticleMaps } from "./particleMaps";

const hasMesh = (o: THREE.Object3D) => {
  let found = false;
  o.traverse((c) => { if ((c as THREE.Mesh).isMesh) found = true; });
  return found;
};

/** Run a model's imported particle emitters (`extras.bawthubParticles`).
 *  Call before useModelControls: authored-inactive, meshless gate nodes are
 *  hidden first, so the menu's show/hide actions decide whether an emitter
 *  runs and an untouched toggle reads as off. No-op without particles. */
export function useModelParticles(
  parser: GLTFParser | undefined,
  scene: THREE.Object3D,
  saved: ControlValues | undefined,
): ParticleRuntimes {
  const rootScene = useThree((s) => s.scene);
  const emitters = useMemo(() => (parser ? readParticlesSpec(parser.json) : null), [parser]);
  const controls = useMemo(() => (parser ? readControlsSpec(parser.json) : null), [parser]);
  const runtimesRef = useRef<EmitterRuntime[]>([]);

  useEffect(() => {
    if (!parser || !emitters) return;
    const byIndex = new Map<number, THREE.Object3D>();
    scene.traverse((o) => {
      const a = parser.associations.get(o);
      if (a && a.nodes !== undefined && !byIndex.has(a.nodes)) byIndex.set(a.nodes, o);
    });
    // The exporter keeps every node active; VRChat starts these off. Only
    // empty (meshless) gates are hidden, so no visible geometry changes.
    // Left hidden on unmount: they draw nothing and the loader caches the scene.
    for (const e of emitters) for (const g of e.gates) {
      const o = byIndex.get(g.node);
      if (o && !g.active && !hasMesh(o)) o.visible = false;
    }
    const rts: EmitterRuntime[] = [];
    // Particle maps are only used here (ShaderMaterial.dispose leaves
    // uniforms), so they are released on unmount; a later mount re-uploads
    // from the parser's cached texture.
    const maps = createParticleMaps(parser);
    for (const e of emitters) {
      const node = byIndex.get(e.node);
      if (!node) continue;
      const rt = new EmitterRuntime(e, node, null);
      rts.push(rt);
      rootScene.add(rt.mesh);
      if (e.render.texture !== undefined) void maps.load(rt, e.render.texture);
    }
    runtimesRef.current = rts;
    return () => {
      for (const rt of rts) rt.dispose();
      maps.release();
      runtimesRef.current = [];
    };
  }, [parser, scene, emitters, rootScene]);

  // Menu recolours ("particle" actions) from the saved values.
  useEffect(() => {
    const rts = runtimesRef.current;
    if (!rts.length) return;
    const acts = controls ? [...computeActions(controls, resolveControlValues(controls, saved)).values()] : [];
    const colour = acts.flatMap((a) => (a.kind === "particle" ? [a] : []));
    for (const rt of rts) rt.setColor(applyColorActions(rt.spec, colour));
  }, [controls, saved, emitters]);

  return runtimesRef;
}

export type ParticleRuntimes = MutableRefObject<EmitterRuntime[]>;

/** Advance the emitters. Call after the hooks that pose the model (animation,
 *  vrm.update, physics): useFrame callbacks run in registration order, so
 *  births and attached particles follow this frame's hand, not the last. */
export function useParticleFrame(runtimes: ParticleRuntimes): void {
  useFrame((_, dt) => {
    for (const rt of runtimes.current) rt.update(dt);
  });
}
