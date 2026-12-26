import type { ModelDiscovery } from "./types";

/**
 * Every morph key a single edit to `key` should drive: the key itself and,
 * for a Body edit, same-named morphs on other meshes (clothes that follow it).
 */
export function morphKeysFor(key: string, discovery: Pick<ModelDiscovery, "morphTargets"> | null): string[] {
  const [meshName, morphName] = key.split("::");
  if (meshName !== "Body" || !morphName) return [key];
  const shape = morphName.toLowerCase();
  const followers = discovery?.morphTargets.filter((mt) => mt.meshName !== "Body" && mt.name.toLowerCase() === shape) ?? [];
  return [key, ...followers.map((mt) => `${mt.meshName}::${mt.name}`)];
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
