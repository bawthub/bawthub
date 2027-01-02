"use client";

import { Select } from "@/lib/ui/Select";
import { Switch } from "@/lib/ui/Switch";
import { memoryChoices } from "./helperPcWords";
import type { HelperLimits, HelperSuite } from "./useHelperPcs";

const HINT = "block text-caption text-[var(--text-secondary)]";
const ROW = "flex items-center justify-between gap-3 border-t border-white/10 py-2.5";

/** How much of a PC to use: while adding it, and later under its row. */
export default function LimitFields({ name, memory, knowsIdle, limits, disabled, onChange }: {
  name: string; memory: number | null;
  /** Whether the PC can tell when someone is using it. */
  knowsIdle: boolean;
  limits: HelperLimits; disabled: boolean; onChange: (patch: Partial<HelperLimits>) => void;
}) {
  const { suites, memory_limit_mb: limit, only_when_idle: idle } = limits;
  const box = (suite: HelperSuite, title: string, hint: string) => (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 py-1.5">
      <input type="checkbox" className="size-4 shrink-0 accent-cyan-400" checked={suites.includes(suite)} disabled={disabled}
        onChange={(event) => onChange({ suites: (["focused", "full"] as const).filter((each) => each === suite ? event.target.checked : suites.includes(each)) })} />
      <span>{title}<span className={HINT}>{hint}</span></span>
    </label>
  );
  return <>
    <fieldset className="mb-2">
      <legend className="mb-1.5 font-semibold">What can run here</legend>
      {box("focused", "Focused tests", "Check one change and the parts it affects.")}
      {box("full", "Full test suite", "Run all the project's automated checks before release. This can take longer.")}
      {!suites.length && <p role="alert" className="text-amber-200">Choose at least one type. To pause all work, turn off New work.</p>}
    </fieldset>
    <div className={ROW}>
      <span>Memory limit<span className={HINT}>For all tests on this PC</span></span>
      <Select ariaLabel={`Memory limit on ${name}`} value={limit ? String(limit) : ""} options={memoryChoices({ memory_mb: memory, memory_limit_mb: limit })} disabled={disabled}
        onChange={(value) => onChange({ memory_limit_mb: value ? Number(value) : null })} className="w-36 shrink-0" />
    </div>
    <div className={ROW}>
      <span>Only when idle<span className={HINT}>{knowsIdle || idle
        ? "Wait for 10 minutes without keyboard or mouse activity before starting a test."
        : "Not available: this PC can't tell BawtHub when someone is using it."}</span></span>
      <Switch words label={`Only when idle on ${name}`} on={idle} disabled={disabled || (!knowsIdle && !idle)} onChange={(on) => onChange({ only_when_idle: on })} />
    </div>
  </>;
}
