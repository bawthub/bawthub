import { useEffect } from "react";
import type * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { ControlsSpec } from "./modelControls";

/**
 * TASK-3641: a wrap skirt follows the hips with smooth weights while the thigh
 * under it follows the leg, so a pose that swings a leg pushes a little skin
 * out through the cloth. Instead of moving any geometry, worn wardrobe pieces
 * are drawn as if a hair nearer the camera, so skin up to GARMENT_DEPTH_BIAS
 * beyond the cloth still loses the depth test and stays hidden. Only depth is
 * biased: the garment's on-screen position and shading are unchanged.
 */
export const GARMENT_DEPTH_BIAS = 0.015; // metres along the view ray

const MARK = "bawthubGarmentBias";
const BIAS_GLSL = `
  #include <project_vertex>
  {
    vec4 bhBiased = mvPosition;
    bhBiased.xyz -= normalize(mvPosition.xyz) * ${GARMENT_DEPTH_BIAS.toFixed(4)};
    vec4 bhClip = projectionMatrix * bhBiased;
    gl_Position.z = bhClip.z / bhClip.w * gl_Position.w;
  }
`;

/** The wardrobe pieces: nodes a menu control shows and hides. */
export function wardrobeNodes(parser: GLTFParser, scene: THREE.Object3D, spec: ControlsSpec): THREE.Object3D[] {
  const names = new Set<string>();
  for (const a of spec.baseline) if (a.kind === "visible") names.add(a.node);
  for (const rows of Object.values(spec.effects)) for (const r of rows) for (const a of r.actions) if (a.kind === "visible") names.add(a.node);
  const nodeIndex = new Map<string, number>();
  (parser.json.nodes ?? []).forEach((n: { name?: string }, i: number) => { if (n.name && !nodeIndex.has(n.name)) nodeIndex.set(n.name, i); });
  const byIndex = new Map<number, THREE.Object3D>();
  scene.traverse((o) => {
    const a = parser.associations.get(o);
    if (a && a.nodes !== undefined && !byIndex.has(a.nodes)) byIndex.set(a.nodes, o);
  });
  const out: THREE.Object3D[] = [];
  for (const name of names) {
    const idx = /^#\d+$/.test(name) ? Number(name.slice(1)) : nodeIndex.get(name);
    const o = idx === undefined ? undefined : byIndex.get(idx);
    if (o) out.push(o);
  }
  return out;
}

type Biasable = THREE.Material & { userData: Record<string, unknown> };

/** Bias opaque garment materials' depth toward the camera. Returns a cleanup. */
export function installGarmentDepthBias(garments: THREE.Object3D[]): () => void {
  const done: { mat: Biasable; compile: THREE.Material["onBeforeCompile"]; key: () => string }[] = [];
  const seen = new Set<THREE.Material>();
  for (const g of garments) g.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const mat = m as Biasable;
      // See-through cloth (lace, fishnet) must show the skin behind it.
      if (!mat || seen.has(mat) || mat.transparent || mat.userData[MARK]) continue;
      seen.add(mat);
      const compile = mat.onBeforeCompile;
      const key = mat.customProgramCacheKey;
      mat.onBeforeCompile = function (shader, renderer) {
        compile.call(this, shader, renderer);
        shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", BIAS_GLSL);
      };
      mat.customProgramCacheKey = function () { return `${key.call(this)}|${MARK}`; };
      mat.userData[MARK] = true;
      mat.needsUpdate = true;
      done.push({ mat, compile, key });
    }
  });
  return () => {
    for (const { mat, compile, key } of done) {
      mat.onBeforeCompile = compile;
      mat.customProgramCacheKey = key;
      delete mat.userData[MARK];
      mat.needsUpdate = true;
    }
  };
}

export function useGarmentDepthBias(scene: THREE.Object3D, parser: GLTFParser, spec: ControlsSpec | null): void {
  useEffect(() => {
    if (!spec) return;
    const garments = wardrobeNodes(parser, scene, spec);
    if (!garments.length) return;
    return installGarmentDepthBias(garments);
  }, [scene, parser, spec]);
}
