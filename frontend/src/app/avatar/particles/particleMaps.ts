import * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";

type MapTarget = { setMap(tex: THREE.Texture): void };

/** Loads emitter textures from the glTF parser and owns their release.
 *  Particle meshes live outside the avatar's own disposal traversal, and
 *  emitters share maps, so each texture is disposed exactly once: on
 *  `release()`, or on arrival if it lands after release. A bad index, a
 *  synchronous loader throw or a failed decode leaves the soft dot. */
export function createParticleMaps(parser: Pick<GLTFParser, "getDependency" | "json">) {
  const owned = new Set<THREE.Texture>();
  let live = true;
  const textureCount = Array.isArray(parser.json?.textures) ? parser.json.textures.length : 0;

  const load = (target: MapTarget, index: number): Promise<void> => {
    if (!Number.isInteger(index) || index < 0 || index >= textureCount) return Promise.resolve();
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(parser.getDependency("texture", index));
    } catch {
      return Promise.resolve(); // a malformed texture entry throws before the promise exists
    }
    return pending.then((tex) => {
      if (!(tex instanceof THREE.Texture)) return; // the loader resolves null on a failed decode
      if (live) { target.setMap(tex); owned.add(tex); return; }
      if (!owned.has(tex)) { owned.add(tex); tex.dispose(); } // arrived after release
    }, () => { /* keep the soft dot */ });
  };

  const release = () => {
    live = false;
    for (const tex of owned) tex.dispose();
  };

  return { load, release };
}
