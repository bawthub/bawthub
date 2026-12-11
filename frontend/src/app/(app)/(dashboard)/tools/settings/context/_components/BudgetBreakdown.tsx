"use client";

import type { ContextSeedResponse } from "@/app/tools/api";
import { Loader2, RotateCcw } from "lucide-react";
import SourceBadge from "./SourceBadge";
import { CONTEXT_GROUPS, formatContextValue, isOverride, type ContextKey, type ResolvedSetting } from "../_lib/contextModel";
import ContextSettingEditor from "./ContextSettingEditor";
import { useContextSettingMutations, type ContextScope } from "./useContextSettingMutations";

const BOUNDS = [
  ["scope", "history_scope"],
  ["raw cap", "history_tokens"],
  ["max age (h)", "history_max_age_hours"],
  ["summaries", "summary_count"],
  ["msg cap (chars)", "seed_message_max_chars"],
] as const satisfies ReadonlyArray<readonly [string, ContextKey]>;

/** What stopped the seed growing (TASK-2999), so raising the wrong knob isn't a mystery. */
const BINDING_LABEL: Record<NonNullable<ContextSeedResponse["binding_limit"]>, string> = {
  raw_cap: "Limited by the raw cap. Raise it for more full messages.",
  summary_count: "Limited by the summary count. Raise it for older history.",
  budget: "Limited by the prompt budget.",
  history: "All available history is included. Higher limits won't add more.",
};

export const BOUNDED_CONTEXT_KEYS = BOUNDS.map(([, key]) => key);

type BoundsEditor = {
  scope: ContextScope;
  resolved: Map<string, ResolvedSetting>;
  onSaved: () => unknown;
};

function BoundsControls({ seed, editor }: { seed: ContextSeedResponse; editor?: BoundsEditor }) {
  // Optional editor keeps stand-alone calculated-budget consumers read-only.
  const { busyKey, error, save, reset } = useContextSettingMutations(editor?.scope ?? { type: "global" }, editor?.onSaved ?? (() => {}));
  return (
    <div className="@container mt-3 border-t border-white/10 pt-2">
      <p className="mb-1.5 text-caption uppercase tracking-wider text-white/60">Bounded by</p>
      {error ? <p role="alert" className="mb-2 text-caption text-red-200">{error}</p> : null}
      <div className="grid grid-cols-1 gap-2 @[36rem]:grid-cols-2">
        {BOUNDS.map(([label, key]) => {
          const meta = CONTEXT_GROUPS.flatMap((group) => group.keys).find((meta) => meta.key === key)!;
          const entry = editor?.resolved.get(key) ?? seed.sizing?.[key];
          const readOnly = !editor || (editor.scope.type === "bot" && !meta.botOverridable);
          return (
            <div key={key} className="min-w-0 rounded-lg border border-white/10 bg-white/[0.02] px-2 py-1.5" data-context-bound={key}>
              <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
                <span className="text-caption text-white/70">{label}</span>
                <SourceBadge source={entry?.source} />
              </div>
              {readOnly ? (
                <p className="flex min-h-11 items-center justify-between gap-2 text-caption text-white/60">
                  <span>{editor ? "Global only · read-only" : "Read-only"}</span>
                  <span className="font-mono">{formatContextValue(entry?.value)}</span>
                </p>
              ) : (
                <div className="flex min-w-0 items-center gap-2">
                  <ContextSettingEditor meta={meta} value={entry?.value} label={label} fill
                    disabled={busyKey !== null || entry?.value === undefined}
                    onCommit={(value) => save(key, value)} />
                  {busyKey === key ? <Loader2 aria-label={`Saving ${label}`} className="h-4 w-4 shrink-0 animate-spin text-white/60" />
                    : editor.scope.type === "bot" && isOverride(entry?.source) ? (
                      <button type="button" aria-label={`Reset ${label} to default`} title="Reset to default (delete override)"
                        disabled={busyKey !== null} onClick={() => reset(key)}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/15 text-white/70 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300">
                        <RotateCcw className="h-4 w-4" />
                      </button>
                    ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function fmt(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return n.toLocaleString();
}

/**
 * The calculated context picture for a bot (TASK-620): the Tier-2 budget
 * decomposition (window → reserve → prompt budget) and how much of it the
 * NEXT `/new` seed will actually consume, split raw vs summaries. Turns the
 * abstract knobs into a concrete "this is what will be sent" answer.
 *
 * Degrades gracefully: pre-deploy the backend returns only `budget_tokens`
 * (no `budget`/`sizing` blocks); we render what we have.
 */
export default function BudgetBreakdown({ seed, editor }: { seed: ContextSeedResponse; editor?: BoundsEditor }) {
  const window = seed.budget?.context_window ?? null;
  const reserve = seed.budget?.effective_reserve ?? null;
  const budget = seed.budget?.prompt_budget ?? seed.budget_tokens ?? 0;
  const used = seed.stats?.approx_tokens ?? 0;
  const usedPct = budget > 0 ? Math.min(100, (used / budget) * 100) : 0;

  const rows: Array<{ label: string; value: string; tone?: string }> = [
    { label: "Model context window", value: fmt(window), tone: "text-white/85" },
    { label: "− Output reserve", value: reserve === null ? "—" : `−${fmt(reserve)}`, tone: "text-amber-200/80" },
    { label: "= Prompt budget", value: fmt(budget), tone: "text-cyan-200" },
  ];

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="flex items-center justify-between">
        <h4 className="text-caption font-semibold uppercase tracking-wider text-white/60">
          Calculated budget
        </h4>
        <span className="font-mono text-caption text-white/35">{seed.model}</span>
      </div>

      {/* Window → reserve → budget ledger */}
      <dl className="mt-2 space-y-1">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between text-caption">
            <dt className="text-white/55">{r.label}</dt>
            <dd className={`font-mono ${r.tone ?? "text-white/80"}`}>{r.value}</dd>
          </div>
        ))}
      </dl>

      {/* Usage bar — how much of the budget the next /new seed consumes */}
      <div className="mt-3">
        <div className="flex items-center justify-between text-caption text-white/45">
          <span>Next /new seed uses</span>
          <span className="font-mono text-white/70">
            {fmt(used)} / {fmt(budget)} · {usedPct.toFixed(usedPct < 1 ? 2 : 0)}%
          </span>
        </div>
        <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-gradient-to-r from-cyan-400/70 to-emerald-400/70"
            style={{ width: `${Math.max(usedPct, used > 0 ? 1.5 : 0)}%` }}
          />
        </div>
        <div className="mt-1 flex items-center gap-3 text-caption text-white/45">
          <span>{seed.stats?.message_count ?? 0} raw msgs</span>
          <span>·</span>
          <span>{seed.stats?.summary_count ?? 0} summaries</span>
          <span>·</span>
          <span>{seed.stats?.total_count ?? 0} rows total</span>
          {(seed.stats?.trimmed_count ?? 0) > 0 ? (
            <>
              <span>·</span>
              <span className="text-amber-200/70">
                {seed.stats?.trimmed_count} trimmed to cap
              </span>
            </>
          ) : null}
        </div>
        {seed.binding_limit ? (
          <div className="mt-1 text-caption text-white/55">{BINDING_LABEL[seed.binding_limit]}</div>
        ) : null}
      </div>

      {/* Sizing knobs that bound the buckets, with provenance */}
      {seed.sizing ? <BoundsControls seed={seed} editor={editor} /> : null}
    </div>
  );
}
