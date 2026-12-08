/**
 * The BawtHub skills packaged in this install's images (TASK-2532). Pure.
 *
 * llm-bawt reports the bundle baked into the app image and the one each agent
 * bridge reported for itself. The two image roles are read separately: they
 * normally come from the same release, but nothing here assumes it.
 */

export type SkillBundle = { revision: string; skills: string[] };
export type BridgeSkillBundle = { slot: string; backend: string; status: string; bundle: SkillBundle | null };
export type SkillBundles = { app: SkillBundle | null; bridges: BridgeSkillBundle[] };

const REVISION = /^[0-9a-f]{7,64}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseSkillBundle(value: unknown): SkillBundle | null {
  const r = record(value);
  if (!r || typeof r.revision !== "string" || !REVISION.test(r.revision) || !Array.isArray(r.skills)) return null;
  const skills = r.skills.filter((s): s is string => typeof s === "string" && NAME.test(s)).slice(0, 200);
  return { revision: r.revision, skills };
}

export function parseSkillBundles(value: unknown): SkillBundles | null {
  const r = record(value);
  if (!r) return null;
  const bridges = Array.isArray(r.bridges) ? r.bridges.flatMap((row): BridgeSkillBundle[] => {
    const b = record(row);
    if (!b || typeof b.slot !== "string" || typeof b.backend !== "string" || typeof b.status !== "string") return [];
    return [{ slot: b.slot.slice(0, 64), backend: b.backend.slice(0, 64), status: b.status.slice(0, 32), bundle: parseSkillBundle(b.bundle) }];
  }).slice(0, 50) : [];
  return { app: parseSkillBundle(r.app), bridges };
}
