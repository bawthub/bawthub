/**
 * TASK-1971: bot tag chip colors. Pure helpers shared by every place tags render.
 *
 * - Grant tags keep the gold treatment (authority); no other tag can be gold.
 * - Behaviour tags (system vocabulary) get fixed muted tones from code.
 * - Role tags use their catalog `color` (a palette key, llm-bawt
 *   `bot_tags/store.TAG_COLORS`) or, when unset or unknown, a stable automatic
 *   color derived from the slug, so every tag is colored with zero setup.
 */
import { isGrantTag } from "./botGrants";
import { BEHAVIOR_TAG } from "./botTags";

/** The palette keys llm-bawt accepts, in picker order. Amber/yellow are reserved for grants. */
export const TAG_COLORS = ["sky", "teal", "emerald", "lime", "indigo", "violet", "fuchsia", "rose"] as const;
export type TagColor = (typeof TAG_COLORS)[number];

/** Tinted background + border + text, readable on the dark theme. Literal so Tailwind emits them. */
const PALETTE: Record<TagColor, string> = {
  sky: "border-sky-400/35 bg-sky-400/15 text-sky-200",
  teal: "border-teal-400/35 bg-teal-400/15 text-teal-200",
  emerald: "border-emerald-400/35 bg-emerald-400/15 text-emerald-200",
  lime: "border-lime-400/35 bg-lime-400/15 text-lime-200",
  indigo: "border-indigo-400/40 bg-indigo-400/15 text-indigo-200",
  violet: "border-violet-400/40 bg-violet-400/15 text-violet-200",
  fuchsia: "border-fuchsia-400/35 bg-fuchsia-400/15 text-fuchsia-200",
  rose: "border-rose-400/35 bg-rose-400/15 text-rose-200",
};

/** Swatch fill for the picker. */
export const TAG_SWATCH: Record<TagColor, string> = {
  sky: "bg-sky-400",
  teal: "bg-teal-400",
  emerald: "bg-emerald-400",
  lime: "bg-lime-400",
  indigo: "bg-indigo-400",
  violet: "bg-violet-400",
  fuchsia: "bg-fuchsia-400",
  rose: "bg-rose-400",
};

/** Behaviour tags: fixed, muted, not catalog-editable. */
const SYSTEM_TONES: Record<string, string> = {
  [BEHAVIOR_TAG.private]: "border-red-300/25 bg-red-400/[0.08] text-red-200/80",
  [BEHAVIOR_TAG.noGlobalSearch]: "border-slate-300/25 bg-slate-400/10 text-slate-300",
  [BEHAVIOR_TAG.inactive]: "border-zinc-400/25 bg-zinc-500/10 text-zinc-400",
};
const SYSTEM_FALLBACK = "border-white/15 bg-white/[0.06] text-white/65";

export function isTagColor(value: unknown): value is TagColor {
  return typeof value === "string" && (TAG_COLORS as readonly string[]).includes(value);
}

/**
 * A stable palette key from the slug, the same in every client and session:
 * FNV-1a with a murmur3 finalizer (plain FNV's low bits put coder and reviewer
 * on one color). Eight hues will collide sometimes; the catalog color overrides.
 */
export function autoTagColor(slug: string): TagColor {
  const text = `role:${slug}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return TAG_COLORS[(hash >>> 0) % TAG_COLORS.length];
}

/** What a tag looks like: gold for a grant, otherwise the chip classes to apply. */
export type TagTone = { grant: true } | { grant: false; className: string };

/**
 * The tone for a tag. `kind`/`color` come from the catalog when it's loaded;
 * without them a known behaviour slug still gets its fixed tone and anything
 * else its automatic color.
 */
export function tagTone(slug: string, entry?: { kind?: string; color?: string | null } | null): TagTone {
  if (isGrantTag(slug)) return { grant: true };
  if (slug in SYSTEM_TONES) return { grant: false, className: SYSTEM_TONES[slug] };
  if (entry?.kind === "behavior") return { grant: false, className: SYSTEM_FALLBACK };
  const key = isTagColor(entry?.color) ? entry.color : autoTagColor(slug);
  return { grant: false, className: PALETTE[key] };
}

/**
 * Just the border colour of a tag's tone, for a rule or outline in the tag's
 * colour (the Tags page's bot block). Grants get their gold.
 */
export function tagBorderClassName(slug: string, entry?: { kind?: string; color?: string | null } | null): string {
  const tone = tagTone(slug, entry);
  if (tone.grant) return "border-amber-300/40";
  return tone.className.split(" ").find((c) => c.startsWith("border-")) ?? "border-white/15";
}

/** The chip classes for a non-grant tag; undefined for a grant (callers keep their gold treatment). */
export function tagChipClassName(slug: string, entry?: { kind?: string; color?: string | null } | null): string | undefined {
  const tone = tagTone(slug, entry);
  return tone.grant ? undefined : tone.className;
}
