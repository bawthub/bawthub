/**
 * Curated context-management model (TASK-620).
 *
 * The registry (`/v1/config/schema`) is the source of truth for every setting's
 * label / help / default / type. This module does NOT redefine that — it only
 * declares WHICH keys are "context" settings, how to GROUP them for a
 * human-readable page, their ORDER, and per-key UI hints (bot-overridable vs
 * global-only). Everything else (label, help, default) is pulled live from the
 * schema so this never drifts from the backend.
 */

import type { EffectiveConfigResponse, ContextSeedResponse } from "@/app/tools/api";

export interface ResolvedSetting {
  value: unknown;
  source: string;
  /** false when this setting is inert on the bot's type (agent/chat). */
  consumed?: boolean;
  /** Kept from someone who isn't an admin: neither the value nor its source is known. */
  withheld?: boolean;
}

export type ContextKey =
  | "history_scope"
  | "history_tokens"
  | "history_max_age_hours"
  | "conversation_gap_hours"
  | "seed_message_max_chars"
  | "summary_count"
  | "compact_context"
  | "session_memory_continuity"
  | "request_output_reserve"
  | "model_context_window_default"
  | "agent_compact_threshold"
  | "agent_auto_new"
  | "agent_auto_new_percent"
  | "agent_auto_new_cache_expired"
  | "agent_auto_new_cache_min_tokens"
  | "summarization_job";

export interface ContextKeyMeta {
  key: ContextKey;
  /** Fallback label if the registry has none. */
  fallbackLabel: string;
  /** Can this be overridden per-bot? Global-only keys are read-only on a bot. */
  botOverridable: boolean;
  /** Render hint. "enum" uses `options`. */
  widget: "int" | "bool" | "enum" | "string";
  options?: readonly string[];
  /** Short unit suffix for display (e.g. "tokens", "msgs"). */
  unit?: string;
  /** Replace the registry label or help where the page's own wording is clearer. */
  label?: string;
  help?: string;
  /** Numbers outside min/max are not saved. Min defaults to 0. */
  min?: number;
  max?: number;
  /** Keep fractions; other number settings save whole numbers. */
  decimal?: boolean;
  /**
   * The setting is an object and this row edits one of its fields. Saving merges
   * into the stored object; the other fields stay in the advanced editor.
   */
  field?: string;
}

export interface ContextGroup {
  id: string;
  title: string;
  blurb: string;
  /** Desktop column. Each stacks on its own, so uneven sections leave no holes. */
  column: "left" | "right";
  keys: ContextKeyMeta[];
}

/**
 * The ordered, grouped context surface. Groups read top-to-bottom the way the
 * assembler ladder actually runs: WHAT to include (scope) -> how big the RAW
 * bucket is -> how big the SUMMARY bucket is -> the physical BUDGET ceiling ->
 * the offline summarization job that produces the summaries.
 */
export const CONTEXT_GROUPS: readonly ContextGroup[] = [
  {
    id: "scope",
    title: "What gets included",
    blurb: "Recent messages and summaries can be included together or separately.",
    column: "left",
    keys: [
      {
        key: "history_scope",
        fallbackLabel: "History scope",
        botOverridable: true,
        widget: "enum",
        options: ["inline+summaries", "inline", "summaries", "none"] as const,
      },
      {
        key: "session_memory_continuity",
        fallbackLabel: "Session memory continuity",
        botOverridable: true,
        widget: "bool",
      },
    ],
  },
  {
    id: "raw",
    title: "Raw history",
    blurb: "The most recent messages, kept in their original words.",
    column: "left",
    keys: [
      {
        key: "history_tokens",
        fallbackLabel: "History tokens (raw cap)",
        botOverridable: true,
        widget: "int",
        unit: "tokens",
      },
      {
        key: "history_max_age_hours",
        fallbackLabel: "Max history age (0 = unlimited)",
        botOverridable: true,
        widget: "int",
        unit: "hours",
      },
      {
        key: "conversation_gap_hours",
        fallbackLabel: "Fresh-conversation gap (0 = off)",
        botOverridable: true,
        widget: "int",
        unit: "hours",
        decimal: true,
      },
      {
        key: "seed_message_max_chars",
        fallbackLabel: "Seed per-message cap (0 = unlimited)",
        label: "Character limit per message",
        botOverridable: true,
        widget: "int",
        unit: "chars",
      },
    ],
  },
  {
    id: "summaries",
    title: "Summaries",
    blurb: "Older summaries fill the room left after recent messages, up to this limit.",
    column: "left",
    keys: [
      {
        key: "summary_count",
        fallbackLabel: "Summary count",
        botOverridable: true,
        widget: "int",
        unit: "summaries",
      },
      {
        key: "compact_context",
        fallbackLabel: "Compact context",
        botOverridable: true,
        widget: "bool",
      },
    ],
  },
  {
    id: "budget",
    title: "Context budget",
    blurb:
      "The model's context window minus its reply reserve sets the prompt budget. Each model can have its own window and compact size, and an agent bot its own compact size on its page. The two Start fresh switches can be changed per bot here.",
    column: "right",
    keys: [
      {
        key: "request_output_reserve",
        fallbackLabel: "Output reserve",
        botOverridable: false,
        widget: "int",
        unit: "tokens",
      },
      {
        key: "model_context_window_default",
        fallbackLabel: "Default context window",
        botOverridable: false,
        widget: "int",
        unit: "tokens",
      },
      {
        key: "agent_compact_threshold",
        fallbackLabel: "Agent compact size",
        botOverridable: false,
        widget: "int",
        unit: "tokens",
      },
      {
        key: "agent_auto_new",
        fallbackLabel: "Start fresh before compacting",
        botOverridable: true,
        widget: "bool",
      },
      {
        key: "agent_auto_new_percent",
        fallbackLabel: "Start fresh at (% of compact size)",
        botOverridable: false,
        widget: "int",
        unit: "%",
        max: 100,
      },
      {
        key: "agent_auto_new_cache_expired",
        fallbackLabel: "Start fresh when the prompt cache expires",
        botOverridable: true,
        widget: "bool",
      },
      {
        key: "agent_auto_new_cache_min_tokens",
        fallbackLabel: "Expired cache: only sessions over",
        botOverridable: false,
        widget: "int",
        unit: "tokens",
      },
    ],
  },
  {
    id: "job",
    title: "Summarization job",
    blurb:
      "These settings run in the background for all bots. They determine when older sessions are summarized.",
    column: "right",
    keys: [
      {
        key: "summarization_job",
        fallbackLabel: "Minimum messages per session",
        label: "Minimum messages per session",
        help: "How many messages a session needs before the background job can summarize it.",
        botOverridable: false,
        widget: "int",
        unit: "messages",
        min: 1,
        field: "min_messages_per_session",
      },
    ],
  },
] as const;

const metaOf = (key: ContextKey): ContextKeyMeta =>
  CONTEXT_GROUPS.flatMap((group) => group.keys).find((meta) => meta.key === key)!;

/**
 * The same settings on a bot's own page, in the order someone sets up a bot.
 * The global budget section splits in two: what fits, and when to start fresh.
 */
export const BOT_CONTEXT_GROUPS: readonly ContextGroup[] = [
  ...CONTEXT_GROUPS.filter((group) => group.id === "scope" || group.id === "raw"),
  ...CONTEXT_GROUPS.filter((group) => group.id === "summaries")
    .map((group) => ({ ...group, keys: [...group.keys, metaOf("summarization_job")] })),
  {
    id: "budget",
    title: "Context budget",
    blurb: "The model window minus the reply reserve is the space available for the prompt.",
    column: "right",
    keys: [metaOf("request_output_reserve"), metaOf("model_context_window_default")],
  },
  {
    id: "fresh",
    title: "Start fresh",
    blurb: "When to start a new session instead of compacting the current one.",
    column: "right",
    keys: [
      metaOf("agent_compact_threshold"),
      metaOf("agent_auto_new"),
      metaOf("agent_auto_new_percent"),
      metaOf("agent_auto_new_cache_expired"),
      metaOf("agent_auto_new_cache_min_tokens"),
    ],
  },
];

export const ALL_CONTEXT_KEYS: readonly ContextKey[] = CONTEXT_GROUPS.flatMap(
  (g) => g.keys.map((k) => k.key)
);

/**
 * The label shown for a setting. A registry label's "(hours)" is dropped when
 * the field already shows that unit.
 */
export function contextSettingLabel(meta: ContextKeyMeta, registryLabel: string | undefined): string {
  if (meta.label) return meta.label;
  if (!registryLabel) return meta.fallbackLabel;
  const suffix = ` (${meta.unit})`;
  return meta.unit && registryLabel.endsWith(suffix) ? registryLabel.slice(0, -suffix.length) : registryLabel;
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** The value a row shows. The backend fills a stored object's missing fields from the defaults. */
export function rowValue(meta: ContextKeyMeta, setting: ResolvedSetting | undefined, registryDefault: unknown): unknown {
  if (!meta.field) return setting?.value;
  return { ...asObject(registryDefault), ...asObject(setting?.value) }[meta.field];
}

/** What is stored globally for an object setting. Built-in defaults aren't stored, so a save never pins them. */
export function storedObject(setting: ResolvedSetting | undefined): Record<string, unknown> {
  return sourceKind(setting?.source) === "global" ? asObject(setting?.value) : {};
}

/** Whether a row's own value is set globally: a field row only when that field is stored. */
export function isSetGlobally(meta: ContextKeyMeta, setting: ResolvedSetting | undefined): boolean {
  if (meta.field) return Object.hasOwn(storedObject(setting), meta.field);
  return sourceKind(setting?.source) === "global";
}

/** The value to save for a row: a field row keeps every other stored field. */
export function savedValue(meta: ContextKeyMeta, setting: ResolvedSetting | undefined, value: unknown): unknown {
  return meta.field ? { ...storedObject(setting), [meta.field]: value } : value;
}

/** A number the setting accepts, or null. */
export function acceptedNumber(meta: ContextKeyMeta, n: number): number | null {
  if (!Number.isFinite(n)) return null;
  const next = meta.decimal ? n : Math.trunc(n);
  return next < (meta.min ?? 0) || next > (meta.max ?? Infinity) ? null : next;
}

/** Why an advanced edit of an object setting can't be saved, or null when it can. */
export function objectProblem(meta: ContextKeyMeta, value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "Use a JSON object, with names and values inside { }.";
  const field = meta.field ? (value as Record<string, unknown>)[meta.field] : undefined;
  if (field !== undefined && (typeof field !== "number" || acceptedNumber(meta, field) !== field)) {
    return `${meta.field} must be a whole number of ${meta.min ?? 0} or more.`;
  }
  return null;
}

/** Who set a value: nobody, the global defaults, or this bot. */
export type SourceKind = "default" | "global" | "bot";

export function sourceKind(source: string | undefined): SourceKind {
  // An older per-bot value (agent_backend_config) is still the bot's own.
  if (isOverride(source) || source === "agent_backend_config") return "bot";
  return source === "global" || source === "global_override" ? "global" : "default";
}

/** True when the resolved value came from a bot override (highest precedence). */
export function isOverride(source: string | undefined): boolean {
  return source === "bot" || source === "bot_override";
}

export function formatContextValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "number") return value.toLocaleString();
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * Merge the two provenance sources into one map keyed by context setting:
 * - `/v1/config/effective` flags+settings cover the registry-backed keys
 *   (incl. the `consumed` inert-on-this-bot signal).
 * - the context-seed `sizing` block is authoritative for the sizing knobs
 *   (history_scope / history_tokens / summary_count).
 * Someone who isn't an admin gets neither, so `eff` is null and every key is withheld.
 */
export function buildResolvedFromBot(
  eff: EffectiveConfigResponse | null,
  seed: ContextSeedResponse | null,
): Map<string, ResolvedSetting> {
  const map = new Map<string, ResolvedSetting>();
  for (const f of eff?.flags ?? []) {
    map.set(f.key, { value: f.value, source: f.source, consumed: f.consumed });
  }
  for (const s of eff?.settings ?? []) {
    if (!map.has(s.key)) map.set(s.key, { value: s.value, source: s.source });
  }
  if (seed?.sizing) {
    for (const [key, entry] of Object.entries(seed.sizing)) {
      const prev = map.get(key);
      map.set(key, { value: entry.value, source: entry.source, consumed: prev?.consumed });
    }
  }
  for (const key of ALL_CONTEXT_KEYS) {
    if (!map.has(key)) map.set(key, { value: undefined, source: "code_default", withheld: eff === null });
  }
  return map;
}
