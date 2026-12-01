import type { WebGLRenderer } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { VRMLoaderPlugin } from "@pixiv/three-vrm";

// Basis/KTX2 transcoder assets are copied into /public/basis (see scripts/optimize-vrm).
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
  opts: { vrm?: boolean } = {},
): void {
  loader.setKTX2Loader(getKtx2Loader(gl));
  loader.setMeshoptDecoder(MeshoptDecoder);
  if (opts.vrm) {
    loader.register((parser) => new VRMLoaderPlugin(parser));
  }
}
