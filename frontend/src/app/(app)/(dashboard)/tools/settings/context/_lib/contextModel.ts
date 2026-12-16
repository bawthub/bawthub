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
  | "summarization_job";

export interface ContextKeyMeta {
  key: ContextKey;
  /** Fallback label if the registry has none. */
  fallbackLabel: string;
  /** Can this be overridden per-bot? Global-only keys are read-only on a bot. */
  botOverridable: boolean;
  /** Render hint. "enum" uses `options`; "json" uses a JSON editor. */
  widget: "int" | "bool" | "enum" | "json" | "string";
  options?: readonly string[];
  /** Short unit suffix for display (e.g. "tokens", "msgs"). */
  unit?: string;
}

export interface ContextGroup {
  id: string;
  title: string;
  blurb: string;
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
    title: "1 · What gets included",
    blurb:
      "The two independent carry-bits: raw recent messages and/or rolling summaries. Neither gates the other — summary-only is a real mode.",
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
    title: "2 · Raw history bucket",
    blurb:
      "How much verbatim recent conversation to carry, bounded by a token cap.",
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
      },
      {
        key: "seed_message_max_chars",
        fallbackLabel: "Seed per-message cap (0 = unlimited)",
        botOverridable: true,
        widget: "int",
        unit: "chars",
      },
    ],
  },
  {
    id: "summaries",
    title: "3 · Summary bucket",
    blurb:
      "How many rolling summaries of older sessions to inject. They fill the remaining physical budget after raw, capped by this count.",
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
    title: "4 · Physical budget ceiling",
    blurb:
      "Global, except Start fresh before compacting. The model's context window minus the reply reserve = the total prompt budget every bucket above shares. Per-bot value comes from the model catalog. The agent compact threshold is when Claude Code agents auto-compact; a model's own threshold in the catalog overrides it. Start fresh before compacting (per bot) begins a new session with the usual recap once a turn ends past the set share of that threshold.",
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
        fallbackLabel: "Agent compact threshold",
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
      },
    ],
  },
  {
    id: "job",
    title: "5 · Summarization job",
    blurb:
      "Global-only. The offline job that folds old sessions into the summaries consumed above (session gap, min messages, protected recent turns, trigger tokens).",
    keys: [
      {
        key: "summarization_job",
        fallbackLabel: "Summarization job",
        botOverridable: false,
        widget: "json",
      },
    ],
  },
] as const;

export const ALL_CONTEXT_KEYS: readonly ContextKey[] = CONTEXT_GROUPS.flatMap(
  (g) => g.keys.map((k) => k.key)
);

/** Source-provenance → badge presentation. Mirrors EffectiveConfigDrawer. */
export const SOURCE_STYLES: Record<string, { cls: string; label: string }> = {
  code_default: { cls: "border-white/15 bg-white/5 text-white/50", label: "default" },
  default: { cls: "border-white/15 bg-white/5 text-white/50", label: "default" },
  global: { cls: "border-sky-400/30 bg-sky-500/10 text-sky-200/80", label: "global" },
  global_override: { cls: "border-sky-400/30 bg-sky-500/10 text-sky-200/80", label: "global" },
  bot: { cls: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200/80", label: "bot override" },
  bot_override: { cls: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200/80", label: "bot override" },
  request_flag: { cls: "border-amber-400/30 bg-amber-500/10 text-amber-200/80", label: "per-turn" },
  agent_backend_config: { cls: "border-fuchsia-400/30 bg-fuchsia-500/10 text-fuchsia-200/80", label: "legacy" },
};

export function sourceStyle(source: string | undefined) {
  return (
    SOURCE_STYLES[source ?? ""] ?? {
      cls: "border-white/15 bg-white/5 text-white/50",
      label: source || "default",
    }
  );
}

/** True when the resolved value came from a bot override (highest precedence). */
export function isOverride(source: string | undefined): boolean {
  return source === "bot" || source === "bot_override";
}

export function formatContextValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * Merge the two provenance sources into one map keyed by context setting:
 * - `/v1/config/effective` flags+settings cover the registry-backed keys
 *   (incl. the `consumed` inert-on-this-bot signal).
 * - the context-seed `sizing` block is authoritative for the sizing knobs
 *   (history_scope / history_tokens / summary_count).
 */
export function buildResolvedFromBot(
  eff: EffectiveConfigResponse,
  seed: ContextSeedResponse | null,
): Map<string, ResolvedSetting> {
  const map = new Map<string, ResolvedSetting>();
  for (const f of eff.flags ?? []) {
    map.set(f.key, { value: f.value, source: f.source, consumed: f.consumed });
  }
  for (const s of eff.settings ?? []) {
    if (!map.has(s.key)) map.set(s.key, { value: s.value, source: s.source });
  }
  if (seed?.sizing) {
    for (const [key, entry] of Object.entries(seed.sizing)) {
      const prev = map.get(key);
      map.set(key, { value: entry.value, source: entry.source, consumed: prev?.consumed });
    }
  }
  for (const key of ALL_CONTEXT_KEYS) {
    if (!map.has(key)) map.set(key, { value: undefined, source: "code_default" });
  }
  return map;
}
