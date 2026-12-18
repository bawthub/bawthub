"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, Eye, EyeOff, RotateCcw } from "lucide-react";
import {
  applyControl, controlDisplayLabel, controlGroups, explicitParams, isControlOn, resolveControlValues,
  type ControlsSpec, type ControlValues,
} from "./modelControls";
import { LockButton } from "./LockButton";
import { keepLockedControls, lockKey, type StyleLocks } from "./styleLocks";

/** Rows for a model's imported menu (`extras.bawthubControls`), in the same
 *  look as the Skin & face rows: one collapsible group per submenu, eye
 *  toggles, a select for exclusive choices, buttons for presets, and a count
 *  of the menu entries the viewer can't do. */
export function ModelControlRows({
  spec,
  values,
  inherited,
  onChange,
  filter = "",
  locks,
  onToggleLock,
}: {
  spec: ControlsSpec;
  /** Saved values: only params the user explicitly set */
  values: ControlValues | undefined;
  /** What untouched params show on the scene (a look saved before controls) */
  inherited?: ControlValues;
  onChange: (next: ControlValues | undefined) => void;
  /** Lower-cased search text; rows whose label doesn't match are hidden */
  filter?: string;
  /** Locked settings (see styleLocks.ts); Reset keeps them */
  locks?: StyleLocks;
  onToggleLock?: (key: string) => void;
}) {
  const lock = (param: string | undefined, label: string) =>
    onToggleLock && param ? <LockButton locked={!!locks?.has(lockKey.ctrl(param))} label={label} onToggle={() => onToggleLock(lockKey.ctrl(param))} /> : null;
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [showMissing, setShowMissing] = useState(false);
  // Rows show the actual look: explicit choices, else what the scene inherits.
  const explicit = explicitParams(spec, values);
  const current = resolveControlValues(spec, { ...inherited, ...values });
  const changed = explicit.size > 0;
  const use = (c: Parameters<typeof applyControl>[2], slider?: number) => applyControl(spec, values, c, slider, current);
  const toggleOpen = (name: string) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(name)) n.delete(name); else n.add(name);
    return n;
  });
  const unsupported = spec.controls.filter((c) => c.status === "unsupported");
  const groups = controlGroups(spec)
    .map((g) => ({
      ...g,
      rows: filter && !g.name.toLowerCase().includes(filter)
        ? g.rows.filter((r) => r.label.toLowerCase().includes(filter) || r.controls.some((c) => controlDisplayLabel(c).toLowerCase().includes(filter)))
        : g.rows,
    }))
    .filter((g) => g.rows.length > 0);
  if (groups.length === 0 && (filter || unsupported.length === 0)) return null;

  return (
    <div data-testid="model-control-rows">
      <div className="flex items-center gap-1.5 px-1 min-h-11">
        <span className="flex-1 min-w-0 text-caption font-semibold text-white/60">Avatar menu</span>
        {changed && (
          <button
            onClick={() => onChange(keepLockedControls(values, locks))}
            className="flex items-center justify-center h-11 w-11 -mr-1 text-white/40 hover:text-white/80 shrink-0"
            title="Reset avatar menu"
            aria-label="Reset avatar menu"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <div className="flex flex-col gap-1 ml-2">
        {groups.map((g) => {
          const isOpen = open.has(g.name) || !!filter;
          return (
            <div key={g.name}>
              <button
                onClick={() => toggleOpen(g.name)}
                aria-expanded={isOpen}
                className="flex items-center gap-1.5 w-full min-h-11 text-left px-1 text-caption text-white/55 hover:text-white/90"
              >
                {isOpen ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                <span className="truncate">{g.name}</span>
              </button>
              {isOpen && (
                <div className="flex flex-col ml-3">
                  {g.rows.map((r) => {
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
                </div>
              )}
            </div>
          );
        })}
        {!filter && unsupported.length > 0 && (
          <div>
            <button
              onClick={() => setShowMissing((s) => !s)}
              aria-expanded={showMissing}
              className="flex items-center gap-1.5 w-full min-h-11 text-left px-1 text-caption text-white/50 hover:text-white/80"
            >
              {showMissing ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
              <span className="truncate">Not available here ({unsupported.length})</span>
            </button>
            {showMissing && (
              <ul className="ml-3 flex flex-col gap-2 py-1">
                {unsupported.map((c) => (
                  <li key={c.id} className="px-1 text-caption text-white/55 break-words">
                    {[...c.group, c.label].join(" / ")}
                    {c.reasons?.length ? (
                      <span className="block text-white/45">{shortReason(c.reasons[0])}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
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

function shortReason(r: string): string {
  if (r.startsWith("shader property")) return "shader effect";
  if (r.startsWith("UV tile")) return "no hide shape";
  if (r.startsWith("component enable")) return "Unity component";
  if (r.startsWith("momentary")) return "hold button";
  return r.replace(/ on .*$/, "").replace(/:.*$/, "");
}
