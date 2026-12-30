"use client";

import type { ReactNode } from "react";
import { Loader2, Lock, RotateCcw } from "lucide-react";
import InfoTip from "@/app/_components/InfoTip";
import type { SourceKind } from "../_lib/contextModel";
import { ProvenanceMark } from "./ProvenanceMark";

/** How much room the control needs, and what it does when the row is too narrow for it. */
export type ContextControlKind = "switch" | "select" | "number" | "inline" | "static";

// Phone: a dropdown takes its own line so its value stays readable; very narrow, numbers do too.
const ROW: Record<ContextControlKind, string> = {
  switch: "min-h-[var(--row)]",
  select: "min-h-[var(--row)] @max-[526px]:flex-wrap @max-[526px]:pb-3",
  number: "min-h-[var(--row)] @max-[341px]:flex-wrap @max-[341px]:pb-3",
  static: "min-h-[var(--row)] @max-[341px]:flex-wrap @max-[341px]:pb-3",
  inline: "min-h-[45px] @max-[341px]:flex-wrap",
};
const CONTROL: Record<ContextControlKind, string> = {
  switch: "@[526px]:w-[var(--field)]",
  select: "w-[var(--field)] @max-[526px]:order-last @max-[526px]:w-full",
  number: "w-[var(--field)] @max-[341px]:order-last @max-[341px]:w-full",
  static: "w-[var(--field)] @max-[341px]:order-last @max-[341px]:w-full",
  inline: "w-[calc(7ch+8px+5.6em)] text-body @max-[526px]:w-[118px] @max-[341px]:order-last @max-[341px]:w-full @max-[341px]:pl-[22px] @max-[341px]:pr-[calc(100%-158px)]",
};

/** One setting: where its value comes from, its name and help, the control, and a reset when it can be undone. */
export default function ContextSettingRow({
  settingKey, kind, source, botName, label, note, help, hint, busy = false, inert = false, resettable = false, onReset, resetDisabled, children,
}: {
  settingKey: string;
  kind: ContextControlKind;
  /** Left out when where it comes from isn't known. */
  source?: SourceKind;
  botName?: string;
  label: string;
  /** A second line under the name. */
  note?: string;
  help?: string;
  hint?: string;
  busy?: boolean;
  /** The setting has no effect here. */
  inert?: boolean;
  /** Keep a slot for the reset arrow, so controls stay aligned whether or not it shows. */
  resettable?: boolean;
  onReset?: () => void;
  resetDisabled?: boolean;
  children: ReactNode;
}) {
  return (
    <li data-context-key={settingKey}
      className={`mx-[var(--pad)] flex items-center gap-x-2.5 border-t border-white/[0.07] first:border-t-0 ${ROW[kind]} ${inert ? "opacity-45" : ""}`}>
      <span className="flex w-3 shrink-0 justify-center">
        {busy
          ? <Loader2 aria-label={`Saving ${label}`} className="h-3 w-3 animate-spin text-white/70" />
          : source && <ProvenanceMark kind={source} botName={botName} />}
      </span>
      <div className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1">
          <span className="min-w-0 text-body leading-snug text-white/90 [overflow-wrap:anywhere]">{label}</span>
          {inert ? (
            <span className="rounded border border-white/15 bg-white/5 px-1 py-px text-caption text-white/70">Not used by this bot</span>
          ) : null}
          {note ? <span className="w-full text-caption text-white/60">{note}</span> : null}
        </div>
        <InfoTip label={`About ${label}`} text={help} extra={hint} roomy />
      </div>
      <div className={`flex shrink-0 items-center justify-end ${CONTROL[kind]}`}>{children}</div>
      {resettable ? (
        <span className="flex w-4 shrink-0 justify-center">
          {onReset ? (
            <button type="button" disabled={resetDisabled} onClick={onReset}
              aria-label={`Reset ${label} to the inherited value`} title="Reset to the inherited value"
              className="touch-hit flex items-center text-emerald-200 transition hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}

/** A value this page shows but doesn't edit. */
export function ManagedValue({ value, unit, locked = true }: { value: string; unit?: string; /** Set in Settings → Context rather than here. */ locked?: boolean }) {
  return (
    <div title={locked ? "Managed in Settings → Context" : undefined} className="flex min-w-0 flex-1 items-center justify-end gap-2 text-body tabular-nums text-white/85">
      {locked ? <Lock aria-label="Managed in Settings → Context" className="mr-auto h-3 w-3 shrink-0 text-white/60" /> : null}
      <span className="min-w-0 truncate">{value}</span>
      {unit ? <span className="min-w-[var(--unit,0px)] shrink-0 text-caption text-white/65">{unit}</span> : null}
    </div>
  );
}
