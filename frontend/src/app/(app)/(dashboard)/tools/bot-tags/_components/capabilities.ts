import type { BotTagCapability } from "@/app/tools/api-types";

/** Capability tokens as typed in the tag form: comma or whitespace separated, in order, no repeats. */
export function parseCapabilities(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter(Boolean))];
}

export function formatCapabilities(capabilities: readonly string[]): string {
  return capabilities.join(", ");
}

/** The PATCH for an edited tag: only the fields that changed (a new slug renames it). `color: null` = automatic. */
export function tagPatch(
  before: { slug: string; name: string; description: string; capabilities: readonly string[]; color?: string | null },
  after: { slug: string; name: string; description: string; capabilities: readonly string[]; color?: string | null },
) {
  const patch: { slug?: string; name?: string; description?: string; capabilities?: string[]; color?: string | null } = {};
  if (after.slug !== before.slug) patch.slug = after.slug;
  if (after.name !== before.name) patch.name = after.name;
  if (after.description !== before.description) patch.description = after.description;
  if (after.capabilities.join("\n") !== before.capabilities.join("\n")) patch.capabilities = [...after.capabilities];
  if ((after.color ?? null) !== (before.color ?? null)) patch.color = after.color ?? null;
  return patch;
}

/** Selected tokens the registry doesn't know, in their saved order. */
export function unknownCapabilities(selected: readonly string[], known: readonly BotTagCapability[]): string[] {
  const slugs = new Set(known.map((c) => c.slug));
  return selected.filter((s) => !slugs.has(s));
}
