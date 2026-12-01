// Pure presentation helpers for the skills UI (TASK-1309). No resolution rules
// live here: which mode a bot gets, and from where, comes from llm-bawt's
// effective view (`origin`, `mode`, `applied`, `reason`). These helpers only
// turn that data into labels.

import { botSettingsHref } from "../botTagAssignment";
import type {
  BotSkillsView,
  HarnessCapabilities,
  ResolvedSkill,
  SkillAssignment,
  SkillCatalogEntry,
  SkillMode,
  SkipReason,
} from "./api";

/** Show a per-bot budget bar in lists only once the bot is this close to its cap. */
export const NEAR_CAP_RATIO = 0.8;

/** "850", "3.3k", "16.0k": one decimal once in thousands, so totals line up. */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens));
  return `${(tokens / 1000).toFixed(1)}k`;
}

/** A cap reads as a round figure when it is one: 25000 → "25k", 12500 → "12.5k". */
export function formatCap(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  return tokens % 1000 === 0 ? `${tokens / 1000}k` : `${(tokens / 1000).toFixed(1)}k`;
}

export function budgetLabel(used: number, cap: number): string {
  return `${formatTokens(used)} / ${formatCap(cap)}`;
}

export function isNearCap(used: number, cap: number): boolean {
  return cap > 0 && used >= cap * NEAR_CAP_RATIO;
}

export type CaveatTone = "info" | "warn" | "muted";

export interface Caveat {
  key: string;
  tone: CaveatTone;
  text: string;
}

/**
 * Caveat chips from a harness's capability record, never from a per-bot or
 * per-harness string: a new harness gets correct chips from its data alone.
 * Given one skill's `mode`, the injection caveats show only when it's Injected.
 */
export function harnessCaveats(cap: HarnessCapabilities, mode?: SkillMode): Caveat[] {
  const name = cap.harness;
  if (!cap.supported || cap.injection === "not_applied") {
    return [{ key: "unsupported", tone: "muted", text: `${name} · skills not applied` }];
  }
  const out: Caveat[] = [];
  if (mode !== undefined && mode !== "inject") return out;
  if (cap.injection === "until_first_compaction") {
    out.push({
      key: "injection",
      tone: "warn",
      text: `${name} · injected from session start until the first automatic compaction`,
    });
  }
  if (cap.reinject_on_resume === "unverified") {
    out.push({ key: "resume", tone: "warn", text: `${name} · re-injection on resume unverified` });
  }
  return out;
}

/** One line on how injected skills live in this harness, for the bot panel. */
export function harnessSummary(cap: HarnessCapabilities): string {
  if (!cap.supported || cap.injection === "not_applied") {
    return `${cap.harness}: skills are not applied on this harness.`;
  }
  if (cap.injection === "persistent") {
    return `${cap.harness}: injected skills ride the pinned system prompt on every turn.`;
  }
  if (cap.injection === "until_first_compaction") {
    return `${cap.harness}: injected skills last from session start until the first automatic compaction.`;
  }
  return `${cap.harness}: injection is ${cap.injection.replace(/_/g, " ")}.`;
}

/** The tag slug an effective entry was inherited from, or null for a bot row. */
export function originTag(origin: string): string | null {
  return origin.startsWith("tag:") ? origin.slice(4) : null;
}

/** The origin of a global ("all bots") rule in an effective entry. */
export const GLOBAL_ORIGIN = "global";

export type RowKind = "inherited" | "global" | "override" | "unassigned";

export interface RowState {
  mode: ResolvedSkill["mode"];
  kind: RowKind;
  /** The tag the mode came from (inherited rows only). */
  tag: string | null;
  /** Whether any of the bot's tags has a rule for this skill. */
  tagRuleExists: boolean;
  /** What clearing the bot's own row is called; null when it has none. */
  clearLabel: "Reset to tag" | "Reset to all bots" | "Clear" | null;
}

/**
 * Describe one bot × skill cell from the backend's resolved entry. A skill
 * with no entry has no row reaching the bot, so it is on (the harness finds it).
 * `globalMode` is the skill's all-bots rule (catalog `global_mode`), if any.
 */
export function rowState(
  entry: ResolvedSkill | undefined,
  botTags: readonly string[],
  tagRules: readonly SkillAssignment[],
  globalMode: SkillMode | null = null,
): RowState {
  const tagRuleExists = tagRules.some((rule) => rule.scope_type === "tag" && botTags.includes(rule.scope_id));
  if (!entry) {
    return { mode: "enable", kind: "unassigned", tag: null, tagRuleExists, clearLabel: null };
  }
  const tag = originTag(entry.origin);
  if (tag) return { mode: entry.mode, kind: "inherited", tag, tagRuleExists, clearLabel: null };
  if (entry.origin === GLOBAL_ORIGIN) {
    return { mode: entry.mode, kind: "global", tag: null, tagRuleExists, clearLabel: null };
  }
  return {
    mode: entry.mode,
    kind: "override",
    tag: null,
    tagRuleExists,
    clearLabel: tagRuleExists ? "Reset to tag" : globalMode ? "Reset to all bots" : "Clear",
  };
}

const MODE_LABEL: Record<SkillMode, string> = { disable: "Off", enable: "On", inject: "Injected" };

export function modeLabel(mode: SkillMode): string {
  return MODE_LABEL[mode];
}

/** Where an inherited entry came from, for read-only lines: "all bots rule" or "tag coder". */
export function originLabel(origin: string): string {
  if (origin === GLOBAL_ORIGIN) return "all bots rule";
  const tag = originTag(origin);
  return tag ? `tag ${tag}` : "this bot";
}

/** Catalog skills this bot has no own row for: what its "Add skill" picker offers. */
export function addableSkills(
  catalog: readonly SkillCatalogEntry[],
  entries: readonly ResolvedSkill[],
  query: string,
): SkillCatalogEntry[] {
  const own = new Set(entries.filter((entry) => entry.origin === "bot").map((entry) => entry.ref));
  return catalog.filter((skill) => !own.has(skill.ref) && matchesQuery(skill, query));
}

const SKIP_COPY: Record<SkipReason, string> = {
  protected_bot: "protected bot · never applied",
  unsupported_harness: "harness can't apply skills",
  not_in_bundle: "bundle bot · skills come from its bundle",
  source_missing: "skill not found in the source",
  over_cap: "over the token cap · not injected",
  no_effect: "no effect · nothing disables it",
  catalog_unreadable: "not applied · skill catalog unreadable",
};

export function skipReasonLabel(reason: string | null): string | null {
  if (!reason) return null;
  return SKIP_COPY[reason as SkipReason] ?? reason.replace(/_/g, " ");
}

export interface SkillUsage {
  injected: string[];
  disabled: string[];
}

/** Which bots a skill is injected into or hidden from, from the backend's effective views. */
export function skillUsage(views: readonly BotSkillsView[]): Map<string, SkillUsage> {
  const usage = new Map<string, SkillUsage>();
  for (const view of views) {
    for (const entry of view.entries) {
      if (!entry.applied || entry.mode === "enable") continue;
      const bucket = usage.get(entry.ref) ?? { injected: [], disabled: [] };
      bucket[entry.mode === "inject" ? "injected" : "disabled"].push(view.slug);
      usage.set(entry.ref, bucket);
    }
  }
  return usage;
}

/**
 * Partial data reads as a lower bound, never as a count or as "none":
 * `unreadable` bots' views failed, so they may also match.
 */
export function botCountLabel(known: number, unreadable: number): string {
  if (unreadable > 0) return `${known}+ bots`;
  return `${known} ${known === 1 ? "bot" : "bots"}`;
}

export function emptyUsageLabel(unreadable: number): string {
  return unreadable > 0 ? "No exceptions on any readable bot" : "On for every bot";
}

export type SkillFilter = "all" | "injected" | "disabled" | "default";

export const SKILL_FILTERS: { key: SkillFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "injected", label: "Injected" },
  { key: "disabled", label: "Disabled" },
  { key: "default", label: "No exceptions" },
];

export function matchesFilter(usage: SkillUsage | undefined, filter: SkillFilter): boolean {
  const injected = usage?.injected.length ?? 0;
  const disabled = usage?.disabled.length ?? 0;
  switch (filter) {
    case "injected":
      return injected > 0;
    case "disabled":
      return disabled > 0;
    case "default":
      return injected + disabled === 0;
    default:
      return true;
  }
}

export function matchesQuery(skill: SkillCatalogEntry, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [skill.ref, skill.name, skill.description].some((value) => value.toLowerCase().includes(needle));
}

export interface BudgetSegment {
  ref: string;
  tokens: number;
}

/** Injected skills that count against the budget, in admission order. */
export function budgetSegments(entries: readonly ResolvedSkill[]): BudgetSegment[] {
  return entries
    .filter((entry) => entry.mode === "inject" && entry.applied && entry.tokens != null)
    .map((entry) => ({ ref: entry.ref, tokens: entry.tokens as number }));
}

/**
 * Distinct, ordered hues for budget segments so adjacent skills never blend.
 * Cycled when a bot injects more skills than there are hues.
 */
export const SEGMENT_HUES = [
  "bg-amber-400",
  "bg-sky-400",
  "bg-fuchsia-400",
  "bg-emerald-400",
  "bg-rose-400",
  "bg-violet-400",
  "bg-lime-400",
  "bg-cyan-400",
] as const;

export function segmentHue(index: number): string {
  return SEGMENT_HUES[index % SEGMENT_HUES.length];
}

/** The anchor of the Skills panel in the bot editor. */
export const BOT_SKILLS_ANCHOR = "skills";

/** A bot's Skills tab in the bot editor; the anchor keeps the panel in view. */
export function botSkillsHref(slug: string): string {
  return `${botSettingsHref(slug)}&tab=skills#${BOT_SKILLS_ANCHOR}`;
}
