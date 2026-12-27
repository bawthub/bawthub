/**
 * Plain-language summaries for the built-in tags on the Tags page (TASK-2401).
 * The catalog description stays the technical definition and is shown under
 * "Details"; this is what the tag does to a bot, in one or two sentences.
 * An unknown built-in falls back to its catalog description.
 */
const PLAIN: Record<string, string> = {
  approve_ops: "Can approve or turn down other bots' requests to run server operations. Only an admin, or a bot allowed to manage grants, can give it, with a reason, and private bots' requests never go to it.",
  external: "Marks a stand-in for an agent outside the family. It must also be switched off (Inactive).",
  private: "Hidden from other bots and from anyone who isn't an admin: they can't see it or read anything it says. It's left out of background jobs and searches.",
  no_global_search: "Left out of searches across all bots. Other bots can still look it up by name.",
  inactive: "Switched off. It's hidden from bot lists, gets no work, and new messages to it from other bots are refused. Its data is kept.",
};

export function plainBuiltinSummary(tag: { slug: string; description?: string | null }): string {
  return PLAIN[tag.slug] ?? tag.description ?? "";
}

/** Whether the technical definition adds anything beyond the plain summary. */
export function hasTechnicalDetails(tag: { slug: string; description?: string | null }): boolean {
  return Boolean(tag.description && PLAIN[tag.slug] && tag.description !== PLAIN[tag.slug]);
}

/** Split a tag's bots into live ones and retired (profile deleted) ones. */
export function splitRetired<U extends { has_profile: boolean }>(uses: readonly U[]): { live: U[]; retired: U[] } {
  return { live: uses.filter((u) => u.has_profile), retired: uses.filter((u) => !u.has_profile) };
}
