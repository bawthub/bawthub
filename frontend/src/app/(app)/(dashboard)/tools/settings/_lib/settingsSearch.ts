/**
 * Client-side Settings search (TASK-921).
 *
 * Indexes what the app already knows as data: the Settings section tabs
 * (navigation menu), every registry setting from `/v1/config/schema`
 * (label + help + key), and the Tuning page's curated runtime keys. Sections
 * that contribute no setting entries are reported as "not indexed" — their
 * controls live in static component code, so search can only find the
 * section itself.
 */
import type { ConfigSchemaEntry } from "@/app/tools/api-types";
import type { ResolvedMainMenuEntry, ResolvedMainMenuItem } from "@/lib/navigation/types";
import { CONTEXT_GROUPS, contextSettingLabel, type ContextKeyMeta } from "../context/_lib/contextModel";
import type { StaticSettingsControl } from "./staticSettingsKeywords";

export const SETTINGS_ROOT = "/settings";
/** Runtime settings are edited on Tuning, which lives under Bots (TASK-2168). */
export const TUNING_PATH = "/bots/tuning";

export interface SettingsSection {
  label: string;
  description: string;
  href: string;
}

export interface SettingsSearchEntry {
  kind: "section" | "setting";
  label: string;
  /** Help/description text, searched and shown as a snippet. */
  detail: string;
  /** Registry/runtime key, when the entry is a setting. */
  key?: string;
  href: string;
  sectionLabel: string;
}

export interface CuratedSearchKey {
  key: string;
  description: string;
}

/** Flatten the Settings menu children (groups included) into link sections. */
export function settingsSections(children: readonly ResolvedMainMenuEntry[]): SettingsSection[] {
  const out: SettingsSection[] = [];
  const add = (item: ResolvedMainMenuItem) => {
    if (item.hidden || item.external || out.some((section) => section.href === item.href)) return;
    out.push({ label: item.label, description: item.description, href: item.href });
  };
  for (const entry of children) {
    if (entry.kind === "GROUP") entry.children.forEach(add);
    else add(entry);
  }
  return out;
}

const CONTEXT_KEYS = new Map<string, ContextKeyMeta>(
  CONTEXT_GROUPS.flatMap((g) => g.keys.map((k) => [k.key, k] as const)),
);

/** Which Settings page edits a registry setting. */
export function sectionPathForSetting(key: string, entry: Pick<ConfigSchemaEntry, "ui_widget" | "storage">): string {
  if (CONTEXT_KEYS.has(key)) return `${SETTINGS_ROOT}/context`;
  if (entry.ui_widget === "model" && entry.storage === "runtime_setting") return "/ops/automation";
  return TUNING_PATH;
}

export function buildSettingsIndex(
  sections: readonly SettingsSection[],
  schema: Record<string, ConfigSchemaEntry> | undefined,
  curated: readonly CuratedSearchKey[],
  staticControls: Readonly<Record<string, readonly StaticSettingsControl[]>> = {},
): SettingsSearchEntry[] {
  const labelFor = (href: string) => sections.find((s) => s.href === href)?.label ?? "Settings";
  const entries: SettingsSearchEntry[] = sections.map((s) => ({
    kind: "section",
    label: s.label,
    detail: s.description,
    href: s.href,
    sectionLabel: "Section",
  }));
  const seen = new Set<string>();
  for (const [key, entry] of Object.entries(schema ?? {})) {
    // Request flags and backend wiring are not user-editable settings.
    if (entry.storage !== "runtime_setting") continue;
    const href = sectionPathForSetting(key, entry);
    // Results carry the name the Context page shows; an object setting keeps its own.
    const context = CONTEXT_KEYS.get(key);
    seen.add(key);
    entries.push({
      kind: "setting",
      label: context && entry.label && !context.field ? contextSettingLabel(context, entry.label) : entry.label || key,
      detail: entry.help ?? "",
      key,
      href,
      sectionLabel: labelFor(href),
    });
  }
  const tuning = TUNING_PATH;
  for (const c of curated) {
    if (seen.has(c.key)) continue;
    entries.push({ kind: "setting", label: c.key, detail: c.description, key: c.key, href: tuning, sectionLabel: labelFor(tuning) });
  }
  for (const s of sections) {
    for (const c of staticControls[s.href] ?? []) {
      entries.push({ kind: "setting", label: c.label, detail: c.detail, href: s.href, sectionLabel: s.label });
    }
  }
  return entries;
}

/** Sections with no setting entries: only the section name is searchable. */
export function unindexedSections(
  sections: readonly SettingsSection[],
  index: readonly SettingsSearchEntry[],
): SettingsSection[] {
  const covered = new Set(index.filter((e) => e.kind === "setting").map((e) => e.href));
  return sections.filter((s) => !covered.has(s.href));
}

/** Every whitespace-separated term must appear in label, key, section or detail. */
export function searchSettings(index: readonly SettingsSearchEntry[], query: string, limit = 50): SettingsSearchEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const scored: Array<[number, SettingsSearchEntry]> = [];
  for (const e of index) {
    const label = e.label.toLowerCase();
    const rawKey = (e.key ?? "").toLowerCase();
    // Raw key matches "history_tokens"; the spaced form matches "history tokens".
    const key = `${rawKey} ${rawKey.replace(/[._]/g, " ")}`;
    const hay = `${label} ${key} ${e.sectionLabel.toLowerCase()} ${e.detail.toLowerCase()}`;
    if (!terms.every((t) => hay.includes(t))) continue;
    // Label/key hits rank above description-only hits; sections first on ties.
    let score = terms.filter((t) => label.includes(t) || key.includes(t)).length * 10;
    if (e.kind === "section") score += 5;
    scored.push([score, e]);
  }
  return scored
    .sort((a, b) => b[0] - a[0] || a[1].label.localeCompare(b[1].label))
    .slice(0, limit)
    .map(([, e]) => e);
}
