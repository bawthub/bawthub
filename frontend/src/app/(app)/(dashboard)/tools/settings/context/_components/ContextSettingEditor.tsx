"use client";

import { useRef, useState } from "react";
import { acceptedNumber, type ContextKeyMeta } from "../_lib/contextModel";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-cyan-300";
// The host sets --control (height) and --unit (unit column width); alone it is a 44px field.
const FIELD = "w-full min-w-0 min-h-[var(--control,44px)] rounded-lg border border-white/15 bg-slate-800/80 py-1";

/** Single-field replacement editor, shared by the list and Bounded by chips. Fills its container. */
export default function ContextSettingEditor({
  meta, value, disabled, onCommit, label = meta.fallbackLabel,
}: {
  meta: ContextKeyMeta;
  value: unknown;
  disabled: boolean;
  onCommit: (value: unknown) => unknown;
  label?: string;
}) {
  const incoming = value === null || value === undefined ? "" : String(value);
  const [snapshot, setSnapshot] = useState(incoming);
  const [draft, setDraft] = useState(incoming);
  const [editing, setEditing] = useState(false);
  const cancelled = useRef(false);

  // Query hydration/reset/refetch updates idle fields, never an active draft.
  // A guarded render adjustment avoids a stale committed frame or effect race.
  if (!editing && snapshot !== incoming) {
    setSnapshot(incoming);
    setDraft(incoming);
  }

  if (meta.widget === "bool") {
    const on = value === true;
    return (
      <button type="button" role="switch" aria-label={label} aria-checked={on} disabled={disabled}
        onClick={() => onCommit(!on)}
        className={`ml-auto flex min-h-11 items-center gap-2.5 rounded-lg pl-2.5 pr-0.5 text-caption text-white/70 transition hover:text-white ${FOCUS}`}>
        <span>{on ? "On" : "Off"}</span>
        <span aria-hidden className={`flex h-[22px] w-[38px] items-center rounded-full p-[3px] transition-colors ${on ? "bg-cyan-600" : "bg-slate-500"}`}>
          <span className={`h-4 w-4 rounded-full bg-white transition-transform ${on ? "translate-x-4" : ""}`} />
        </span>
      </button>
    );
  }
  if (meta.widget === "enum") {
    return (
      <select aria-label={label} disabled={disabled} value={String(value ?? "")}
        onChange={(e) => onCommit(e.target.value)}
        className={`${FIELD} px-2.5 text-body text-white/90 ${FOCUS}`}>
        {(meta.options ?? []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
      </select>
    );
  }

  const isNumber = meta.widget === "int";
  const commit = () => {
    setEditing(false);
    // Restore the effective value after cancel/no-op/failure, including an
    // incoming update which arrived during editing.
    setSnapshot(incoming);
    setDraft(incoming);
    if (cancelled.current || disabled || !draft.trim() || draft === incoming) return;
    if (isNumber) {
      const next = acceptedNumber(meta, Number(draft));
      if (next === null || (value !== null && value !== undefined && next === Number(value))) return;
      void onCommit(next);
    } else {
      void onCommit(draft);
    }
  };
  return (
    <div className={`${FIELD} flex items-center gap-2 px-2.5 focus-within:border-cyan-300/60 focus-within:ring-2 focus-within:ring-cyan-300/30`}>
      <input aria-label={label} type={isNumber ? "number" : "text"} disabled={disabled}
        {...(isNumber ? { min: meta.min ?? 0, max: meta.max, step: meta.decimal ? "any" : 1, inputMode: meta.decimal ? "decimal" : "numeric" } as const : {})}
        value={draft} onFocus={() => { cancelled.current = false; setEditing(true); }} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          // Enter uses the SAME blur path: no Enter + later-blur double write.
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === "Escape") { cancelled.current = true; e.currentTarget.blur(); }
        }}
        onBlur={commit}
        className="min-w-0 flex-1 bg-transparent text-right text-body font-medium tabular-nums text-white/90 [appearance:textfield] focus:outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
      {isNumber && meta.unit ? <span className="min-w-[var(--unit,0px)] shrink-0 text-caption text-white/65">{meta.unit}</span> : null}
    </div>
  );
}
