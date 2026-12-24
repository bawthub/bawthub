import * as THREE from "three";
import type { GLTF, GLTFLoaderPlugin, GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMUtils } from "@pixiv/three-vrm";

/**
 * TASK-3889: keep a loaded model as small as it can be, whatever file it came
 * from. A phone browser kills the page when a model asks for too much.
 *
 * Exporters write one mesh split by material as several primitives that all
 * point at the whole mesh's vertices. three.js then uploads every shape key of
 * the WHOLE mesh once per material: a body with 54k vertices, 79 shape keys and
 * 6 visible materials took 830 MB. Giving each piece only the vertices it draws
 * makes the pieces add up to one body, with the same picture.
 */
export function compactModelGeometry(root: THREE.Object3D): void {
  VRMUtils.removeUnnecessaryVertices(root);
}

/** Give an array's memory back now. A closed model is otherwise only collected
 *  when the browser gets round to it, which on a phone can be too late. */
function freeBuffer(buffer: ArrayBufferLike): void {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) return;
  // Moving a buffer empties the original at once; the moved one is dropped.
  if (typeof buffer.transfer === "function") buffer.transfer(0);
}

const arrayOf = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): ArrayBufferLike => (
  (attribute as THREE.InterleavedBufferAttribute).data ?? attribute as THREE.BufferAttribute
).array.buffer as ArrayBufferLike;

function geometryBuffers(root: THREE.Object3D, into = new Set<ArrayBufferLike>()): Set<ArrayBufferLike> {
  root.traverse((obj) => {
    const geometry = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!geometry) return;
    if (geometry.index) into.add(arrayOf(geometry.index));
    for (const attribute of Object.values(geometry.attributes)) into.add(arrayOf(attribute));
    for (const list of Object.values(geometry.morphAttributes)) for (const attribute of list ?? []) into.add(arrayOf(attribute));
  });
  return into;
}

/** Compact every scene, then free the whole-mesh data the pieces replaced. */
function compactScenes(gltf: GLTF): void {
  const before = new Set<ArrayBufferLike>(), kept = new Set<ArrayBufferLike>();
  for (const scene of gltf.scenes) geometryBuffers(scene, before);
  for (const scene of gltf.scenes) compactModelGeometry(scene);
  for (const scene of gltf.scenes) geometryBuffers(scene, kept);
  for (const clip of gltf.animations) for (const track of clip.tracks) { kept.add(track.times.buffer); kept.add(track.values.buffer); }
  for (const buffer of before) if (!kept.has(buffer)) freeBuffer(buffer);
}

type ParserCache = { cache?: { remove?: (key: string) => void } };

/** Forget the parser's copies of data the meshes now own. The parser stays
 *  alive for style textures and re-reads a buffer view if it needs one again. */
export function releaseParsedBuffers(parser: GLTFParser): void {
  const remove = (parser as unknown as ParserCache).cache?.remove;
  if (!remove) return;
  const json = parser.json as { accessors?: unknown[]; bufferViews?: unknown[] };
  json.accessors?.forEach((_, i) => remove(`accessor:${i}`));
  json.bufferViews?.forEach((_, i) => remove(`bufferView:${i}`));
  // Geometry built from the shared accessors; the scene holds the compact ones.
  (parser as unknown as { primitiveCache: object }).primitiveCache = {};
}

/**
 * Load images as elements, not bitmaps. A bitmap stays fully decoded (16 MB for
 * 2048x2048) for as long as the model is open, worn or not, and a wardrobe
 * carries dozens. An image element keeps the compressed file and the browser
 * decodes it when a piece is first drawn, then may drop the pixels.
 */
function loadImageElements(parser: GLTFParser): void {
  const p = parser as unknown as { textureLoader: THREE.Loader & { isImageBitmapLoader?: boolean } };
  if (!p.textureLoader?.isImageBitmapLoader || typeof Image === "undefined") return;
  const loader = new THREE.TextureLoader(parser.options.manager);
  loader.setCrossOrigin(parser.options.crossOrigin);
  loader.setRequestHeader(parser.options.requestHeader);
  p.textureLoader = loader;
}

/** Loader plugin: compacts the model before anything reads or draws it. One
 *  function identity, so registering it again on a reused loader is a no-op. */
export function modelMemoryPlugin(parser: GLTFParser): GLTFLoaderPlugin {
  loadImageElements(parser);
  return {
    name: "bawthub-model-memory",
    afterRoot(gltf: GLTF) {
      compactScenes(gltf);
      releaseParsedBuffers(parser);
      return null;
    },
  } as GLTFLoaderPlugin;
}

function disposeTextures(holder: object, seen: Set<unknown>): void {
  for (const value of Object.values(holder)) {
    const tex = value as THREE.Texture | null;
    if (tex?.isTexture && !seen.has(tex)) { seen.add(tex); tex.dispose(); }
  }
}

function disposeMaterial(material: THREE.Material, seen: Set<unknown>): void {
  if (seen.has(material)) return;
  seen.add(material);
  disposeTextures(material, seen);
  // Shader materials (MToon) keep their textures in uniforms, behind getters
  // that Object.values doesn't see.
  const uniforms = (material as THREE.ShaderMaterial).uniforms as Record<string, THREE.IUniform> | undefined;
  if (uniforms) {
    disposeTextures(Object.fromEntries(Object.entries(uniforms).map(([k, u]) => [k, u?.value])), seen);
  }
  material.dispose();
}

/** Free everything a model put on the GPU. */
export function disposeObject3D(root: THREE.Object3D): void {
  const seen = new Set<unknown>();
  root.traverse((obj) => {
    const mesh = obj as THREE.SkinnedMesh;
    mesh.geometry?.dispose();
    mesh.skeleton?.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => disposeMaterial(m, seen));
    else if (material) disposeMaterial(material, seen);
  });
}

/**
 * Free a model for good: its graphics memory, its vertex data and its pictures.
 * The object can't be drawn again. `parser` reaches textures the scene doesn't
 * hold, such as style layers.
 */
export function freeModel(root: THREE.Object3D, parser?: GLTFParser): void {
  disposeObject3D(root);
  const buffers = geometryBuffers(root);
  const textures = new Set<THREE.Texture>();
  for (const part of parser?.associations?.keys() ?? []) {
    if ((part as THREE.Texture).isTexture) textures.add(part as THREE.Texture);
  }
  for (const texture of textures) {
    texture.dispose();
    const image = texture.source.data as unknown;
    if (typeof HTMLImageElement !== "undefined" && image instanceof HTMLImageElement) image.removeAttribute("src");
    else if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
  }
  for (const buffer of buffers) freeBuffer(buffer);
  (parser as unknown as { cache?: { removeAll?: () => void } } | undefined)?.cache?.removeAll?.();
}

/**
 * Drop three.js's own copy of the shape keys as soon as the GPU has it. The
 * renderer packs every shape key into one big array per mesh, uploads it once,
 * and then keeps the array for as long as the model is open.
 */
export function dropUploadedShapeKeys(gl: Pick<THREE.WebGLRenderer, "getContext">): void {
  const context = gl.getContext() as WebGL2RenderingContext;
  const upload = context.texSubImage3D as ((...args: unknown[]) => void) | undefined;
  if (!upload) return;
  context.texSubImage3D = ((...args: unknown[]) => {
    upload.apply(context, args);
    const data = args[10];
    // Whole arrays of floats: only shape keys are uploaded this way.
    if (args[0] === context.TEXTURE_2D_ARRAY && data instanceof Float32Array && data.byteLength === data.buffer.byteLength) {
      freeBuffer(data.buffer);
    }
  }) as WebGL2RenderingContext["texSubImage3D"];
}

/** Delete what a closing view put on the GPU, and its drawing buffer. */
export function freeDrawing(gl: Pick<THREE.WebGLRenderer, "domElement">, scene: THREE.Scene): void {
  disposeObject3D(scene);
  scene.traverse((obj) => (obj as THREE.DirectionalLight).shadow?.dispose?.());
  scene.environment?.dispose();
  if ((scene.background as THREE.Texture | null)?.isTexture) (scene.background as THREE.Texture).dispose();
  gl.domElement.width = gl.domElement.height = 1;
}
