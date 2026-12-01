import { isGrantTag } from "@/lib/botGrants";
import { BEHAVIOR_TAG } from "@/lib/botTags";
import type { BotTag } from "@/app/tools/api";

/** One chip in the identity header: a tag this bot has (or has implied). */
export interface TagChip {
  slug: string;
  name: string;
  description: string;
  /** grant = moves only through the Bot Tags grant flow; implied = shown, not stored. */
  kind: "grant" | "behavior" | "role" | "unknown" | "implied";
  catalog?: BotTag;
}

/** One entry in the add-tag picker: a catalog tag this bot doesn't have yet. */
export interface TagOption {
  slug: string;
  name: string;
  description: string;
  group: "Behaviour" | "Custom tags";
  catalog: BotTag;
}

/** Display order for behaviour tags; shared by the chips, the bot editor picker and the Bot Tags page. */
export const BEHAVIOR_ORDER: readonly string[] = [BEHAVIOR_TAG.private, BEHAVIOR_TAG.noGlobalSearch, BEHAVIOR_TAG.inactive];

function kindOf(tag: BotTag): TagChip["kind"] {
  if (isGrantTag(tag.slug)) return "grant";
  return tag.kind === "behavior" ? "behavior" : "role";
}

const KIND_ORDER: Record<TagChip["kind"], number> = { grant: 0, behavior: 1, implied: 2, role: 3, unknown: 4 };

/**
 * The bot's current tags as chips, grants first. A private bot is always out of
 * global search, so that tag shows as implied when it isn't stored. Tags missing
 * from the catalog still show, so they can be removed.
 */
export function currentTagChips(tags: readonly string[] | null, catalog: readonly BotTag[] | undefined): TagChip[] {
  if (!tags) return [];
  const bySlug = new Map((catalog ?? []).map((tag) => [tag.slug, tag]));
  const chips: TagChip[] = tags.map((slug) => {
    const tag = bySlug.get(slug);
    if (!tag) return { slug, name: slug, description: catalog ? "Assigned but missing from the tag catalog." : "", kind: catalog ? "unknown" : "role" };
    return { slug, name: tag.name, description: tag.description || slug, kind: kindOf(tag), catalog: tag };
  });
  if (tags.includes(BEHAVIOR_TAG.private) && !tags.includes(BEHAVIOR_TAG.noGlobalSearch)) {
    const tag = bySlug.get(BEHAVIOR_TAG.noGlobalSearch);
    chips.push({
      slug: BEHAVIOR_TAG.noGlobalSearch,
      name: tag?.name ?? BEHAVIOR_TAG.noGlobalSearch,
      description: "Private bots are always excluded from global search.",
      kind: "implied",
      catalog: tag,
    });
  }
  return chips.sort((a, b) =>
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || (a.kind === "behavior" ? BEHAVIOR_ORDER.indexOf(a.slug) - BEHAVIOR_ORDER.indexOf(b.slug) : 0)
    || a.name.localeCompare(b.name));
}

/** Catalog tags the bot can be given here. Grants are excluded: they are granted on Bot Tags. */
export function addableTagOptions(tags: readonly string[] | null, catalog: readonly BotTag[] | undefined): TagOption[] {
  if (!tags || !catalog) return [];
  const have = new Set(tags);
  const privateBot = have.has(BEHAVIOR_TAG.private);
  return catalog
    .filter((tag) => !isGrantTag(tag.slug) && !have.has(tag.slug))
    .filter((tag) => !(privateBot && tag.slug === BEHAVIOR_TAG.noGlobalSearch))
    .map((tag): TagOption => ({
      slug: tag.slug,
      name: tag.name,
      description: tag.description || tag.slug,
      group: tag.kind === "behavior" ? "Behaviour" : "Custom tags",
      catalog: tag,
    }))
    .sort((a, b) =>
      (a.group === b.group ? 0 : a.group === "Behaviour" ? -1 : 1)
      || (a.group === "Behaviour" ? BEHAVIOR_ORDER.indexOf(a.slug) - BEHAVIOR_ORDER.indexOf(b.slug) : 0)
      || a.name.localeCompare(b.name));
}

/** Grant tags the bot does not hold, offered as links to the grant flow. */
export function ungrantedGrantTags(tags: readonly string[] | null, catalog: readonly BotTag[] | undefined): BotTag[] {
  if (!catalog) return [];
  const have = new Set(tags ?? []);
  return catalog.filter((tag) => isGrantTag(tag.slug) && !have.has(tag.slug));
}
