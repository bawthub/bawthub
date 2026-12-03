"use client";

import { useRef, useState } from "react";
import type { ContextKeyMeta } from "../_lib/contextModel";

function draftValue(meta: ContextKeyMeta, value: unknown): string {
  return meta.widget === "json"
    ? JSON.stringify(value ?? null, null, 2)
    : value === null || value === undefined ? "" : String(value);
}

/** Single-field replacement editor, shared by the list and Bounded by chips. */
export default function ContextSettingEditor({
  meta, value, disabled, onCommit, label = meta.fallbackLabel, fill = false,
}: {
  meta: ContextKeyMeta;
  value: unknown;
  disabled: boolean;
  onCommit: (value: unknown) => unknown;
  label?: string;
  fill?: boolean;
}) {
  const incoming = draftValue(meta, value);
  const [snapshot, setSnapshot] = useState(incoming);
  const [draft, setDraft] = useState(incoming);
  const [editing, setEditing] = useState(false);
  const [jsonErr, setJsonErr] = useState<string | null>(null);
  const cancelled = useRef(false);

  // Query hydration/reset/refetch updates idle fields, never an active draft.
  // A guarded render adjustment avoids a stale committed frame or effect race.
  if (!editing && snapshot !== incoming) {
    setSnapshot(incoming);
    setDraft(incoming);
  }
  const width = fill ? "w-full" : "w-36";
  const focus = "focus-visible:outline-2 focus-visible:outline-cyan-300";

  if (meta.widget === "bool") {
    const on = value === true;
    return (
      <button type="button" aria-label={label} aria-pressed={on} disabled={disabled}
        onClick={() => onCommit(!on)}
        className={`min-h-11 min-w-[52px] rounded-lg border px-2 py-1 text-caption font-medium transition ${focus} ${
          on ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-200" : "border-white/15 bg-white/5 text-white/60"
        }`}>
        {on ? "on" : "off"}
      </button>
    );
  }
  if (meta.widget === "enum") {
    return (
      <select aria-label={label} disabled={disabled} value={String(value ?? "")}
        onChange={(e) => onCommit(e.target.value)}
        className={`${width} min-h-11 min-w-0 rounded-lg border border-white/15 bg-slate-800/80 px-2 py-1 text-body text-white/85 ${focus}`}>
        {(meta.options ?? []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
      </select>
    );
  }
  if (meta.widget === "json") {
    return (
      <div className="flex w-full flex-col items-end gap-1">
        {/* Pretty-printed; height follows the line count (capped) so the
            whole value is visible without an inner scroll in most cases. */}
        <textarea aria-label={label} disabled={disabled} value={draft}
          rows={Math.min(Math.max(draft.split("\n").length, 2), 24)}
          onChange={(e) => { setEditing(true); setDraft(e.target.value); setJsonErr(null); }}
          className={`w-full resize-y rounded-lg border border-white/15 bg-slate-800/80 px-2 py-1 font-mono text-body text-white/85 ${focus}`} />
        {jsonErr ? <span role="alert" className="text-caption text-red-300">{jsonErr}</span> : null}
        <button type="button" disabled={disabled}
          onClick={() => {
            if (!draft.trim() || draft === incoming) return;
            try {
              const next: unknown = JSON.parse(draft);
              setEditing(false);
              setSnapshot(incoming);
              setDraft(incoming);
              void onCommit(next);
            } catch { setJsonErr("Invalid JSON"); }
          }}
          className={`min-h-11 rounded-lg border border-cyan-300/30 bg-cyan-400/10 px-2 py-1 text-caption text-cyan-100 hover:bg-cyan-400/15 ${focus}`}>
          Save JSON
        </button>
      </div>
    );
  }

  const commit = () => {
    setEditing(false);
    // Restore the effective value after cancel/no-op/failure, including an
    // incoming update which arrived during editing.
    setSnapshot(incoming);
    setDraft(incoming);
    if (cancelled.current || disabled || !draft.trim() || draft === incoming) return;
    if (meta.widget === "int") {
      const n = Number(draft);
      if (!Number.isFinite(n)) return;
      const next = Math.trunc(n);
      if (value !== null && value !== undefined && next === Number(value)) return;
      void onCommit(next);
    } else {
      void onCommit(draft);
    }
  };
  return (
    <div className={`flex ${width} min-h-11 min-w-0 items-center gap-1 rounded-lg border border-white/15 bg-slate-800/80 px-2 py-1 focus-within:border-cyan-300/60 focus-within:ring-2 focus-within:ring-cyan-300/30`}>
      <input aria-label={label} type={meta.widget === "int" ? "number" : "text"} disabled={disabled}
        value={draft} onFocus={() => { cancelled.current = false; setEditing(true); }} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          // Enter uses the SAME blur path: no Enter + later-blur double write.
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === "Escape") { cancelled.current = true; e.currentTarget.blur(); }
        }}
        onBlur={commit}
        className="min-w-0 flex-1 bg-transparent text-right font-mono text-body text-white/85 focus:outline-none" />
      {meta.widget === "int" && meta.unit ? <span className="shrink-0 text-caption text-white/50">{meta.unit}</span> : null}
    </div>
  );
}
