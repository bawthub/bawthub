"use client";

import clsx from "clsx";
import { AlertTriangle, Info } from "lucide-react";
import Link from "@/lib/AppLink";
import type { OverCapDetail, SkillMode } from "./api";
import {
  botSkillsHref,
  budgetLabel,
  formatCap,
  formatTokens,
  segmentHue,
  type BudgetSegment,
  type Caveat,
} from "./model";

const MODES: { key: SkillMode; label: string; active: string }[] = [
  { key: "disable", label: "Off", active: "bg-white/15 text-white/90" },
  { key: "enable", label: "On", active: "bg-sky-400/20 text-sky-100" },
  { key: "inject", label: "Injected", active: "bg-amber-400/20 text-amber-100" },
];

/**
 * Off / On / Injected for one scope × skill. On is the default with no row; a
 * bot's own On only matters over a tag's Off. A tag's On never does anything,
 * so tag rules pass `allowOn={false}`.
 */
export function ModeControl({
  value,
  onChange,
  disabled = false,
  allowOn = true,
  label,
}: {
  value: SkillMode;
  onChange: (mode: SkillMode) => void;
  disabled?: boolean;
  allowOn?: boolean;
  /** Accessible group name, e.g. "peer-review for byte". */
  label: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-white/10 bg-white/[0.04] p-0.5"
    >
      {MODES.filter((mode) => allowOn || mode.key !== "enable").map((mode) => {
        const active = value === mode.key;
        return (
          <button
            key={mode.key}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            onClick={() => {
              if (!active) onChange(mode.key);
            }}
            className={clsx(
              "min-h-7 rounded px-2 text-caption font-medium transition-colors pointer-coarse:min-h-11 pointer-coarse:min-w-11",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70",
              "disabled:cursor-not-allowed disabled:opacity-45",
              active ? mode.active : "text-white/55 hover:bg-white/[0.06] hover:text-white/85",
            )}
          >
            {mode.label}
          </button>
        );
      })}
    </div>
  );
}

/** The injected-token budget: distinct hue per skill, cap at the right edge. */
export function BudgetMeter({
  segments,
  used,
  cap,
  perSkillCap,
  showLegend = true,
}: {
  segments: BudgetSegment[];
  used: number;
  cap: number;
  perSkillCap?: number;
  showLegend?: boolean;
}) {
  const over = used > cap;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="text-label font-medium text-white/85">
          Injected budget{" "}
          <span className={clsx("font-mono text-caption", over ? "text-rose-300" : "text-white/60")}>{budgetLabel(used, cap)}</span>
        </span>
        {perSkillCap != null && (
          <span className="text-caption text-white/45">
            {formatCap(perSkillCap)} max per skill · over-cap saves are refused, never truncated
          </span>
        )}
      </div>
      <div
        className="flex h-2 w-full overflow-hidden rounded-full bg-white/[0.07]"
        role="meter"
        aria-label="Injected token budget"
        aria-valuemin={0}
        aria-valuemax={cap}
        aria-valuenow={Math.min(used, cap)}
        aria-valuetext={budgetLabel(used, cap)}
      >
        {segments.map((segment, index) => (
          <span
            key={segment.ref}
            title={`${segment.ref} ${formatTokens(segment.tokens)}`}
            className={clsx("h-full border-r border-slate-950/60 last:border-r-0", segmentHue(index))}
            style={{ width: `${cap > 0 ? Math.min(100, (segment.tokens / cap) * 100) : 0}%` }}
          />
        ))}
      </div>
      {showLegend && segments.length > 0 && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1">
          {segments.map((segment, index) => (
            <li key={segment.ref} className="flex items-center gap-1.5 font-mono text-caption text-white/60">
              <span aria-hidden className={clsx("h-2 w-2 rounded-sm", segmentHue(index))} />
              {segment.ref} {formatTokens(segment.tokens)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const CAVEAT_TONE: Record<Caveat["tone"], string> = {
  info: "border-sky-400/25 bg-sky-400/10 text-sky-100/85",
  warn: "border-amber-400/30 bg-amber-400/10 text-amber-100/90",
  muted: "border-white/10 bg-white/[0.04] text-white/55",
};

export function CaveatChips({ caveats, className }: { caveats: Caveat[]; className?: string }) {
  if (!caveats.length) return null;
  return (
    <div className={clsx("flex flex-wrap gap-1.5", className)}>
      {caveats.map((caveat) => (
        <span
          key={caveat.key}
          className={clsx("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-caption", CAVEAT_TONE[caveat.tone])}
        >
          <Info className="h-3 w-3 shrink-0" aria-hidden />
          {caveat.text}
        </span>
      ))}
    </div>
  );
}

/** A refused write: which bots it would push over a cap, each linking to its Skills panel. */
export function OverCapNotice({ detail, nameOf }: { detail: OverCapDetail; nameOf: (slug: string) => string }) {
  return (
    <div role="alert" className="space-y-1 rounded-lg border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-label text-rose-100/90">
      <p className="flex items-start gap-1.5">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        <span>Not saved: {detail.message}</span>
      </p>
      <ul className="space-y-0.5 pl-5">
        {detail.bots.map((bot) => (
          <li key={bot.bot}>
            <Link
              href={botSkillsHref(bot.bot)}
              className="text-sky-300 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
            >
              {nameOf(bot.bot)}
            </Link>
            : {bot.refs.join(", ")} would not fit ({budgetLabel(bot.injected_tokens, bot.total_cap)} admitted,{" "}
            {formatCap(bot.per_skill_cap)} max per skill). Stop injecting another skill, or leave this one On.
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ModeLegend() {
  return (
    <dl className="space-y-0.5 text-caption text-white/50">
      <div className="flex gap-1.5">
        <dt className="font-medium text-amber-200/90">Injected</dt>
        <dd>body is in the system prompt from the next /new</dd>
      </div>
      <div className="flex gap-1.5">
        <dt className="font-medium text-sky-200/90">On</dt>
        <dd>the default: listed, and the bot loads it when needed</dd>
      </div>
      <div className="flex gap-1.5">
        <dt className="font-medium text-white/75">Off</dt>
        <dd>hidden from the bot. A tag's Off loses to the bot's own On</dd>
      </div>
    </dl>
  );
}
