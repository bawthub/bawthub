"use client";

import { Eye, EyeOff } from "lucide-react";
import {
  applyControl, controlDisplayLabel, isControlOn,
  type ControlRow, type ControlsSpec, type ControlValues,
} from "./modelControls";
import { LockButton } from "./LockButton";
import { lockKey, type StyleLocks } from "./styleLocks";

/** The rows of one menu group (TASK-3647: also shown inline on a clothing
 *  card). `changedOnly` keeps rows whose parameter the user set. */
export function MenuRows({
  spec, rows, values, current, explicit, onChange, locks, onToggleLock, changedOnly = false,
}: {
  spec: ControlsSpec;
  rows: ControlRow[];
  values: ControlValues | undefined;
  current: ControlValues;
  explicit: Set<string>;
  onChange: (next: ControlValues | undefined) => void;
  locks?: StyleLocks;
  onToggleLock?: (key: string) => void;
  changedOnly?: boolean;
}) {
  const lock = (param: string | undefined, label: string) =>
    onToggleLock && param ? <LockButton locked={!!locks?.has(lockKey.ctrl(param))} label={label} onToggle={() => onToggleLock(lockKey.ctrl(param))} /> : null;
  const use = (c: Parameters<typeof applyControl>[2], slider?: number) => applyControl(spec, values, c, slider, current);
  if (changedOnly) rows = rows.filter((r) => r.param && explicit.has(r.param));
  return (
    <>
      {rows.map((r) => {
        const key = `${r.kind}:${r.controls.map((c) => c.id).join(",")}`;
        if (r.kind === "choice") {
          const v = current[r.param!];
          const selected = r.controls.find((c) => c.value === v);
          return (
            <div key={key} className="flex flex-col px-1">
            <div className="flex items-center gap-2 min-h-11">
              <span className="text-caption text-white/60 truncate min-w-0 flex-1">{r.label}</span>
              <select
                aria-label={r.label}
                value={selected ? selected.id : ""}
                onChange={(e) => {
                  const c = r.controls.find((x) => x.id === e.target.value);
                  onChange(c ? use(c) : { ...Object.fromEntries([...explicit].map((k) => [k, values![k]])), [r.param!]: 0 });
                }}
                className="max-w-[9rem] h-11 rounded border border-white/10 bg-black/40 text-caption text-white/80 px-1"
              >
                <option value="">None</option>
                {r.controls.map((c) => (
                  <option key={c.id} value={c.id}>{c.status === "partial" ? `${c.label} (partly)` : c.label}</option>
                ))}
              </select>
              {lock(r.param, r.label)}
            </div>
            {selected?.status === "partial" && <PartialNote reasons={selected.reasons} />}
            </div>
          );
        }
        const c = r.controls[0];
        if (r.kind === "preset") {
          return (
            <button
              key={key}
              onClick={() => onChange(use(c))}
              className="min-h-11 text-left px-1 text-caption text-cyan-400/70 hover:text-cyan-300 truncate"
              title={`Apply ${c.label}`}
            >
              {c.label}
            </button>
          );
        }
        if (r.kind === "slider") {
          const v = current[c.param!] ?? 0;
          return (
            <div key={key} className="flex items-center gap-2 px-1 min-h-11">
              <span className="text-caption text-white/60 truncate min-w-0 flex-1">{c.label}</span>
              <input
                type="range" min={0} max={1} step={0.01} value={v} aria-label={c.label}
                onChange={(e) => onChange(use(c, parseFloat(e.target.value)))}
                className="w-24 h-1 accent-cyan-400 shrink-0"
              />
              {lock(c.param, c.label)}
            </div>
          );
        }
        const on = isControlOn(spec, current, c);
        return (
          <div key={key} className="flex flex-col">
            <div className="flex items-center gap-1">
            <button
              role="switch"
              aria-checked={on}
              onClick={() => onChange(use(c))}
              className="flex flex-1 items-center gap-2 px-1 min-h-11 min-w-0 text-left"
            >
              {on ? <Eye className="h-3.5 w-3.5 text-cyan-400/80 shrink-0" /> : <EyeOff className="h-3.5 w-3.5 text-white/45 shrink-0" />}
              <span className={`text-caption truncate flex-1 min-w-0 ${on ? "text-white/80" : "text-white/55"}`}>{controlDisplayLabel(c)}</span>
              <span className={`text-caption shrink-0 ${on ? "text-cyan-300/80" : "text-white/45"}`}>{on ? "On" : "Off"}</span>
            </button>
            {lock(c.param, controlDisplayLabel(c))}
            </div>
            {on && c.status === "partial" && <PartialNote reasons={c.reasons} />}
          </div>
        );
      })}
    </>
  );
}

/** Visible (not hover-only) note for a control the viewer only partly shows. */
// One plain sentence; raw shader/property detail stays in the import report.
function PartialNote({ reasons }: { reasons?: string[] }) {
  return (
    <p className="ml-6 pt-1 pb-1 px-1 text-caption text-amber-200/60 break-words">{partialSentence(reasons)}</p>
  );
}

export function partialSentence(reasons?: string[]): string {
  const kinds = new Set((reasons ?? []).map(shortReason));
  if (kinds.has("shader effect")) return "Partly shown: some colour or material effects don't appear here.";
  if (kinds.has("Unity component")) return "Partly shown: some in-game effects don't appear here.";
  return "Partly shown: some parts of this option don't appear here.";
}

export function shortReason(r: string): string {
  if (r.startsWith("shader property")) return "shader effect";
  if (r.startsWith("UV tile")) return "no hide shape";
  if (r.startsWith("component enable")) return "Unity component";
  if (r.startsWith("momentary")) return "hold button";
  return r.replace(/ on .*$/, "").replace(/:.*$/, "");
}
