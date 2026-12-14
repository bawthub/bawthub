// TASK-3195: Tuning v2 data model. Every defined runtime setting, where its
// value comes from (default, changed for all bots, a bot's own), grouped by
// topic. Pure: the page renders it, tests cover it.

import type { ConfigSchemaEntry } from "@/app/tools/api-types";
import type { CuratedKey } from "../_lib/tuningCuratedKeys";

export interface SettingRecord {
  scope_type: string;
  scope_id: string;
  key: string;
  value: unknown;
  updated_at?: string | null;
}

/** How a value is edited. */
export type SettingKind = "bool" | "number" | "text" | "list" | "json";

export interface BotOverride {
  bot: string;
  value: unknown;
}

export interface TuningSetting {
  key: string;
  label: string;
  help: string;
  group: string;
  kind: SettingKind;
  /** Undefined when the setting has no install-independent default. */
  defaultValue: unknown;
  /** Read from the global scope only; bots can't set their own. */
  globalOnly: boolean;
  /** The value set for all bots, when one is saved. */
  global?: { value: unknown };
  overrides: BotOverride[];
}

/** Where a row's shown value comes from. */
export type RowSource = "default" | "changed" | "own" | "inherited";

export const OTHER_GROUP = "Other";
const CURATED_GROUP = "System & URLs";

export function kindFor(type: string | undefined, sample: unknown): SettingKind {
  if (type === "bool") return "bool";
  if (type === "int" || type === "float") return "number";
  if (type === "str") return "text";
  if (type === "string_list") return "list";
  if (Array.isArray(sample) && sample.every((v) => typeof v === "string")) return "list";
  if (type === "json") return "json";
  if (typeof sample === "boolean") return "bool";
  if (typeof sample === "number") return "number";
  if (typeof sample === "string") return "text";
  return "json";
}

/** Every defined setting plus any saved key the registry doesn't define, in group order then label. */
export function buildSettings(
  records: readonly SettingRecord[],
  schema: Record<string, ConfigSchemaEntry> | undefined,
  curated: readonly CuratedKey[],
  groupOrder: readonly string[],
): TuningSetting[] {
  const byKey = new Map<string, TuningSetting>();
  for (const [key, entry] of Object.entries(schema ?? {})) {
    if (entry.storage !== "runtime_setting") continue;
    byKey.set(key, {
      key,
      label: entry.label || key,
      help: entry.help ?? "",
      group: entry.group || OTHER_GROUP,
      kind: kindFor(entry.type, entry.default),
      defaultValue: entry.default,
      globalOnly: entry.applies_to.length === 0,
      overrides: [],
    });
  }
  for (const c of curated) {
    if (byKey.has(c.key)) continue;
    byKey.set(c.key, {
      key: c.key, label: c.key, help: c.description, group: CURATED_GROUP,
      kind: kindFor(undefined, c.defaultValue ?? ""), defaultValue: c.defaultValue,
      globalOnly: true, overrides: [],
    });
  }
  for (const r of records) {
    let s = byKey.get(r.key);
    if (!s) {
      s = {
        key: r.key, label: r.key, help: "", group: OTHER_GROUP, kind: kindFor(undefined, r.value),
        defaultValue: undefined, globalOnly: false, overrides: [],
      };
      byKey.set(r.key, s);
    }
    if (r.scope_type === "global") s.global = { value: r.value };
    else if (r.scope_type === "bot") s.overrides.push({ bot: r.scope_id, value: r.value });
  }
  const rank = (g: string) => {
    const i = groupOrder.indexOf(g);
    return i === -1 ? groupOrder.length : i;
  };
  const out = [...byKey.values()];
  for (const s of out) s.overrides.sort((a, b) => a.bot.localeCompare(b.bot));
  return out.sort((a, b) => rank(a.group) - rank(b.group) || a.label.localeCompare(b.label));
}

/** The value all bots use: the saved global, else the default. */
export function allBotsValue(s: TuningSetting): unknown {
  return s.global ? s.global.value : s.defaultValue;
}

/** What a row shows for the current view (null = all bots). */
export function rowView(s: TuningSetting, bot: string | null): { source: RowSource; value: unknown } {
  if (bot) {
    const own = s.overrides.find((o) => o.bot === bot);
    if (own) return { source: "own", value: own.value };
    if (s.global) return { source: "inherited", value: s.global.value };
    return { source: "default", value: s.defaultValue };
  }
  return s.global ? { source: isChanged(s) ? "changed" : "default", value: s.global.value } : { source: "default", value: s.defaultValue };
}

export type TuningFilter = "all" | "changed" | "overrides";

/** Settings visible in a view: a bot's view hides global-only settings. */
export function visibleSettings(settings: readonly TuningSetting[], bot: string | null): TuningSetting[] {
  return bot ? settings.filter((s) => !s.globalOnly || s.overrides.some((o) => o.bot === bot)) : [...settings];
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A saved value for all bots that differs from the default. */
export function isChanged(s: TuningSetting): boolean {
  return Boolean(s.global) && (s.defaultValue === undefined || !sameValue(s.global!.value, s.defaultValue));
}

function hasOverrides(s: TuningSetting, bot: string | null): boolean {
  return bot ? s.overrides.some((o) => o.bot === bot) : s.overrides.length > 0;
}

export function filterCounts(settings: readonly TuningSetting[], bot: string | null): Record<TuningFilter, number> {
  return {
    all: settings.length,
    changed: settings.filter(isChanged).length,
    overrides: settings.filter((s) => hasOverrides(s, bot)).length,
  };
}

export function filterSettings(
  settings: readonly TuningSetting[],
  bot: string | null,
  filter: TuningFilter,
  search: string,
): TuningSetting[] {
  const q = search.trim().toLowerCase();
  return settings.filter((s) => {
    if (filter === "changed" && !isChanged(s)) return false;
    if (filter === "overrides" && !hasOverrides(s, bot)) return false;
    if (!q) return true;
    return s.key.toLowerCase().includes(q) || s.label.toLowerCase().includes(q) || s.help.toLowerCase().includes(q);
  });
}

/** Group settings that are already in display order. */
export function groupSettings(settings: readonly TuningSetting[]): { group: string; settings: TuningSetting[] }[] {
  const groups: { group: string; settings: TuningSetting[] }[] = [];
  for (const s of settings) {
    const last = groups.at(-1);
    if (last && last.group === s.group) last.settings.push(s);
    else groups.push({ group: s.group, settings: [s] });
  }
  return groups;
}

/** Apply a saved or removed value to the cached records, as the server now holds them. */
export function applyRecordChange(
  records: readonly SettingRecord[],
  change: { scope_type: "global" | "bot"; scope_id: string; key: string; value?: unknown; removed?: boolean },
): SettingRecord[] {
  const same = (r: SettingRecord) =>
    r.key === change.key &&
    r.scope_type === change.scope_type &&
    (change.scope_type === "global" || r.scope_id === change.scope_id);
  const rest = records.filter((r) => !same(r));
  if (change.removed) return rest;
  return [...rest, { scope_type: change.scope_type, scope_id: change.scope_id, key: change.key, value: change.value }];
}

/** Short one-line display of a value. */
export function formatValue(value: unknown, kind: SettingKind): string {
  if (value === undefined || value === null) return "Not set";
  if (kind === "bool" || typeof value === "boolean") return value ? "On" : "Off";
  if (Array.isArray(value)) return summarizeList(value);
  if (typeof value === "string") return value === "" ? "Empty" : choiceLabel(value);
  if (typeof value === "number") return String(value);
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "None";
    // {"default": [...], "coder": [...]} reads as "default: 11 items · coder: 3 items".
    return entries
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? `${v.length} item${v.length === 1 ? "" : "s"}` : typeof v === "object" && v ? "…" : String(v)}`)
      .join(" · ") + (entries.length > 3 ? ` +${entries.length - 3} more` : "");
  }
  return String(value);
}

/** A snake_case choice key ("reset_retain_history") reads as "Reset retain history"; other strings are kept. */
export function choiceLabel(value: string): string {
  if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(value)) return value;
  const words = value.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function summarizeList(items: readonly unknown[]): string {
  if (items.length === 0) return "None";
  const shown = items.slice(0, 3).map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", ");
  return items.length > 3 ? `${shown} +${items.length - 3} more` : shown;
}

export type ParseResult = { ok: true; value: unknown } | { ok: false; error: string };

/** Parse editor input for a kind. Lists arrive as arrays already. */
export function parseEdit(kind: SettingKind, input: unknown): ParseResult {
  if (kind === "bool") return { ok: true, value: Boolean(input) };
  if (kind === "list") return Array.isArray(input) ? { ok: true, value: input } : { ok: false, error: "Expected a list." };
  const text = String(input ?? "");
  if (kind === "number") {
    const n = Number(text.trim());
    return text.trim() !== "" && Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: "Enter a number." };
  }
  if (kind === "text") return { ok: true, value: text };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return { ok: false, error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
}
