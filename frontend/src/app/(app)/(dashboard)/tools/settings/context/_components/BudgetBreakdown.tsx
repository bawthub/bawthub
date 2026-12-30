"use client";

import type { ContextSeedResponse } from "@/app/tools/api";
import InfoTip from "@/app/_components/InfoTip";
import { ADMIN_ONLY_VALUE } from "@/lib/useIsAdmin";
import { sourceKind, type ResolvedSetting } from "../_lib/contextModel";
import { ProvenanceMark, sourceLabel } from "./ProvenanceMark";

/** What stopped the seed growing (TASK-2999), so raising the wrong knob isn't a mystery. */
const BINDING_LABEL: Record<NonNullable<ContextSeedResponse["binding_limit"]>, string> = {
  raw_cap: "Limited by the raw history token budget. Raise it for more full messages.",
  summary_count: "Limited by the number of summaries. Raise it for older history.",
  budget: "Limited by the prompt budget.",
  history: "All available history is included. Higher limits won't add more.",
};

function fmt(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : n.toLocaleString();
}

function Term({ label, value, className = "text-white" }: { label: React.ReactNode; value: string; className?: string }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-caption text-white/70">{label}</dt>
      <dd className={`text-body font-semibold tabular-nums @[526px]:text-title ${className}`}>{value}</dd>
    </div>
  );
}

/**
 * The calculated context picture for a bot (TASK-620): window minus reply
 * reserve is the prompt budget, and how much of it the NEXT `/new` will use.
 * It reflects saved settings only. Shows "—" for anything the backend left out,
 * and says so when the budget is kept from someone who isn't an admin (null).
 */
export default function BudgetBreakdown({ seed, reserve }: { seed: ContextSeedResponse; reserve?: ResolvedSetting }) {
  const withheld = seed.budget === null;
  const budget = seed.budget?.prompt_budget ?? seed.budget_tokens ?? 0;
  const used = seed.stats?.approx_tokens ?? 0;
  const usedPct = budget > 0 ? Math.min(100, (used / budget) * 100) : 0;
  const trimmed = seed.stats?.trimmed_count ?? 0;
  const reserveKind = sourceKind(reserve?.source);
  const why = seed.binding_limit ? BINDING_LABEL[seed.binding_limit] : undefined;

  return (
    <div className="flex flex-1 flex-col justify-evenly gap-3.5 bg-slate-950/30 px-[var(--pad,14px)] py-3.5">
      <p className="text-caption text-white/65 [overflow-wrap:anywhere]">{seed.model}</p>

      {withheld ? <p className="text-body text-white/70">Context budget: {ADMIN_ONLY_VALUE}</p> : <dl className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-1.5 @[526px]:gap-2.5">
        <Term label="Model window" value={fmt(seed.budget?.context_window)} />
        <span aria-hidden className="text-slate-400">−</span>
        <Term value={fmt(seed.budget?.effective_reserve)} label={
          <span className="flex items-center gap-1.5" title={`${sourceLabel(reserveKind)} · managed in Settings → Context`}>
            <ProvenanceMark kind={reserveKind} />Reply reserve
          </span>
        } />
        <span aria-hidden className="text-slate-400">=</span>
        <Term label="Prompt budget" value={fmt(budget)} className="text-cyan-200" />
      </dl>}

      <div className="space-y-2">
        <div className="flex items-center gap-2.5 text-label tabular-nums">
          <b className="flex-1 font-medium text-white/90">Next /new</b>
          <span>{fmt(used)} <span className="text-white/65">tokens</span></span>
          {!withheld && <strong className="font-semibold text-cyan-200">{usedPct.toFixed(usedPct > 0 && usedPct < 1 ? 2 : 0)}%</strong>}
        </div>
        {!withheld && <div role="meter" aria-label="Prompt budget used" aria-valuemin={0} aria-valuenow={used} aria-valuemax={budget}
          className="h-[7px] overflow-hidden rounded-full bg-slate-400/20">
          <div className="h-full rounded-full bg-cyan-400" style={{ width: `${Math.max(usedPct, used > 0 ? 1.5 : 0)}%` }} />
        </div>}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption tabular-nums text-white/70">
        <span>{fmt(seed.stats?.message_count ?? 0)} raw messages</span>
        <span>{fmt(seed.stats?.summary_count ?? 0)} summaries</span>
        <span>{fmt(seed.stats?.total_count ?? 0)} rows total</span>
        <span className="flex items-center gap-1">
          {trimmed > 0 ? <span className="text-amber-200">{fmt(trimmed)} trimmed to cap</span> : null}
          <InfoTip label="What limits the next /new" roomy
            text={trimmed > 0 ? `${fmt(trimmed)} long messages were cut to the character limit per message.` : why}
            extra={trimmed > 0 ? why : undefined} />
        </span>
      </div>
    </div>
  );
}
