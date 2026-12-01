import type { ModelDiscovery } from "./types";

/**
 * Every morph key a single edit to `key` should drive: the key itself, its
 * Body/Body_SFW mirror, and same-named morphs on other meshes for body edits.
 */
export function morphKeysFor(key: string, discovery: Pick<ModelDiscovery, "morphTargets"> | null): string[] {
  const keys = [key];
  const [meshName, morphName] = key.split("::");
  const mirrorMesh = meshName === "Body" ? "Body_SFW" : meshName === "Body_SFW" ? "Body" : null;
  if (mirrorMesh) keys.push(`${mirrorMesh}::${morphName}`);
  if ((meshName === "Body" || meshName === "Body_SFW") && discovery && morphName) {
    const lowerName = morphName.toLowerCase();
    for (const mt of discovery.morphTargets) {
      if (mt.meshName === "Body" || mt.meshName === "Body_SFW") continue;
      if (mt.name.toLowerCase() === lowerName) keys.push(`${mt.meshName}::${mt.name}`);
    }
  }
  return keys;
}

/**
 * Overlay a transient (never persisted) morph preview onto the saved
 * overrides. Returns the saved object unchanged when nothing is previewed.
 */
export function withMorphPreview(
  overrides: Record<string, number>,
  previewKeys: readonly string[] | null,
): Record<string, number> {
  if (!previewKeys || previewKeys.length === 0) return overrides;
  const next = { ...overrides };
  for (const k of previewKeys) next[k] = 1;
  return next;
}
