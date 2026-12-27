"use client";

import clsx from "clsx";
import { Check } from "lucide-react";
import type { ReactNode } from "react";

import type { RouteEligibility } from "@/lib/api-types";

const DOT: Record<string, string> = {
  ok: "bg-emerald-400",
  local: "bg-sky-300",
  warning: "bg-amber-300",
};

const STATE_LABEL: Record<string, string> = {
  ok: "Connected",
  local: "Local",
  warning: "Connected, needs attention",
};

/** A route's connection state as a small dot; refused routes are red. */
export function EligibilityDot({ eligibility }: { eligibility: RouteEligibility | null | undefined }) {
  if (!eligibility) return null;
  const tone = eligibility.eligible ? DOT[eligibility.state] ?? DOT.ok : "bg-rose-400";
  const label = eligibility.reason ?? STATE_LABEL[eligibility.state] ?? eligibility.state;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={clsx("inline-block h-1.5 w-1.5 shrink-0 rounded-full", tone)}
    />
  );
}

/** One selectable row in the model picker. */
export function PickerRow({
  title,
  detail,
  selected,
  disabled = false,
  trailing,
  onClick,
  dense = false,
}: {
  title: ReactNode;
  detail?: ReactNode;
  selected: boolean;
  /** Dims the name only: the detail says why it can't be used. */
  disabled?: boolean;
  trailing?: ReactNode;
  onClick: () => void;
  /** Desktop menu rows: shorter, same content. */
  dense?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected}
      className={clsx(
        "flex w-full items-center text-left transition-colors",
        dense ? "min-h-8 gap-2 rounded-md px-2 py-1" : "min-h-[3rem] gap-3 rounded-xl px-3 py-2",
        selected
          ? "bg-cyan-400/12 ring-1 ring-inset ring-cyan-300/30"
          : "enabled:hover:bg-white/[0.06] enabled:active:bg-white/10",
        "disabled:cursor-not-allowed",
      )}
    >
      <span className="min-w-0 flex-1">
        <span title={typeof title === "string" ? title : undefined} className={clsx("block break-words max-sm:line-clamp-2 sm:truncate", disabled ? "text-white/45" : "text-white/90", dense ? "text-caption" : "text-label")}>{title}</span>
        {detail ? <span className="block truncate text-caption text-white/40">{detail}</span> : null}
      </span>
      {trailing}
      {selected && <Check className="h-4 w-4 shrink-0 text-cyan-300" />}
    </button>
  );
}
