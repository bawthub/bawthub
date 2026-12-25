import { Texture, type WebGLRenderer } from "three";
import { GLTFLoader, type GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { VRMLoaderPlugin } from "@pixiv/three-vrm";
import { loadForViewer } from "./modelFiles";
import { modelMemoryPlugin } from "./modelMemory";

// Basis/KTX2 transcoder assets are copied into /public/basis.
const BASIS_TRANSCODER_PATH = "/basis/";

// A single KTX2Loader is reused across loads; detectSupport is (re)bound to the
// active renderer each time so it picks the right GPU texture format.
let ktx2Loader: KTX2Loader | null = null;

function getKtx2Loader(gl: WebGLRenderer): KTX2Loader {
  if (!ktx2Loader) {
    ktx2Loader = new KTX2Loader().setTranscoderPath(BASIS_TRANSCODER_PATH);
  }
  ktx2Loader.detectSupport(gl);
  return ktx2Loader;
}

// useLoader keeps one loader per class and configures it again on every load.
// `register` ignores a callback it already has, so this must be one function:
// a fresh closure each time stacks another VRM plugin per model opened, and
// each one builds the whole rig and its materials again (TASK-3889).
const vrmPlugin = (parser: GLTFParser) => new VRMLoaderPlugin(parser);

/** Teach a loader VRM. Safe to call again on the same loader. */
export function registerVrmPlugin(loader: GLTFLoader): void {
  loader.register(vrmPlugin);
}

/** Let a loader open a packed model (scripts/pack-vrm.mjs) for drawing. */
export function addPackedModelDecoders(loader: GLTFLoader, gl: WebGLRenderer): void {
  loader.setKTX2Loader(getKtx2Loader(gl));
  loader.setMeshoptDecoder(MeshoptDecoder);
}

// Unpacking pictures needs a renderer; whoever only reads names and shapes gets blanks.
const blankPictures = {
  load: (_url: string, onLoad: (texture: Texture) => void) => onLoad(new Texture()),
} as unknown as KTX2Loader;

/** Set up a loader that reads a model's bones and shapes without drawing it. */
export function configureModelReader(loader: GLTFLoader): void {
  loader.setKTX2Loader(blankPictures);
  loader.setMeshoptDecoder(MeshoptDecoder);
  registerVrmPlugin(loader);
}

/**
 * Configure a GLTFLoader for the optimized-asset pipeline:
 *   - KHR_texture_basisu  (KTX2 / Basis textures)  → KTX2Loader
 *   - EXT_meshopt_compression (geometry)           → MeshoptDecoder
 *   - VRMC_vrm (when loading a .vrm)               → VRMLoaderPlugin
 *
 * Uncompressed legacy VRMs still load unchanged — the decoders only engage
 * when the corresponding extension is present in the file.
 */
export function configureAvatarLoader(
  loader: GLTFLoader,
  gl: WebGLRenderer,
  opts: { vrm?: boolean; forget: (url: string) => void },
): void {
  loadForViewer(loader, opts.forget);
  addPackedModelDecoders(loader, gl);
  loader.register(modelMemoryPlugin);
  if (opts.vrm) registerVrmPlugin(loader);
}
