"use client";

import { useState, useCallback } from "react";
import {
  Eye,
  EyeOff,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Save,
  Trash2,
  Plus,
  Check,
  X,
  FolderOpen,
  Pencil,
} from "lucide-react";
import type { MaterialOverrides } from "./AvatarViewer";
import { styleOffKey, type StyleControlSpec } from "./avatar/styleLayers";
import { LockButton } from "./avatar/LockButton";
import { resetStyleControls, lockKey, type StyleLocks } from "./avatar/styleLocks";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ModelSettingsPreset {
  id: string;
  name: string;
  /** What it wears, e.g. "brown blouse, skirt, socks"; bots read it to choose. */
  description?: string | null;
  meshVisibility: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides?: MaterialOverrides;
}

/** Heading of the model-declared style controls section. */
const STYLE_CONTROLS_HEADING = "Skin & face";

// ─── Model style controls (skin, tattoos, face, Add light) ───────────────────

export function StyleControlRows({
  controls,
  values,
  collapsed,
  onToggleCollapsed,
  onChange,
  filter = "",
  locks,
  onToggleLock,
  bare = false,
}: {
  controls: StyleControlSpec[];
  values: Record<string, number> | undefined;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onChange: (next: Record<string, number> | undefined) => void;
  /** Locked settings (see styleLocks.ts); Reset keeps them */
  locks?: StyleLocks;
  onToggleLock?: (key: string) => void;
  /** Lower-cased search text; rows whose label doesn't match are hidden */
  filter?: string;
  /** Rows only, no heading/collapse/reset (the caller's card has its own) */
  bare?: boolean;
}) {
  const valueOf = (c: StyleControlSpec) => values?.[c.id] ?? c.default;
  // A switchable slider's own switch; off keeps the amount for when it's back on.
  const isOff = (c: StyleControlSpec) => !!c.switch && values?.[styleOffKey(c.id)] === 1;
  const byId = new Map(controls.map((c) => [c.id, c]));
  const changed = controls.some((c) => valueOf(c) !== c.default || isOff(c));
  const set = (id: string, v: number) => onChange({ ...(values ?? {}), [id]: v });
  const setOff = (id: string, off: boolean) => {
    const next = { ...(values ?? {}) };
    if (off) next[styleOffKey(id)] = 1; else delete next[styleOffKey(id)];
    onChange(next);
  };
  // A matching row keeps its parent visible for context; the group name
  // matching shows everything.
  let shown = controls;
  const heading = controls.some((c) => c.morphPair) ? "Body, skin & face" : STYLE_CONTROLS_HEADING;
  if (filter && !heading.toLowerCase().includes(filter)) {
    const keep = new Set<string>();
    for (const c of controls) {
      if (!c.label.toLowerCase().includes(filter)) continue;
      keep.add(c.id);
      if (c.parent) keep.add(c.parent);
    }
    shown = controls.filter((c) => keep.has(c.id));
  }
  if (shown.length === 0) return null;
  return (
    <div>
      {!bare && <div className="flex items-center gap-1.5 px-1 py-1">
        <button
          onClick={onToggleCollapsed}
          className="flex items-center gap-1.5 flex-1 min-w-0 text-left text-caption font-semibold text-white/60 hover:text-white/90"
        >
          {collapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          {heading} ({controls.length})
        </button>
        {changed && (
          <button
            onClick={() => onChange(resetStyleControls(values, controls, locks))}
            className="text-white/25 hover:text-white/60 shrink-0"
            title={`Reset ${heading.toLowerCase()}`}
          >
            <RotateCcw className="h-2.5 w-2.5" />
          </button>
        )}
      </div>}
      {(bare || !collapsed) && (
        <div className="flex flex-col gap-1.5 ml-2">
          {shown.map((c) => {
            const v = valueOf(c);
            const parent = c.parent ? byId.get(c.parent) : undefined;
            const disabled = parent ? valueOf(parent) === 0 : false;
            return (
              <div key={c.id} className={`flex items-center gap-2 px-1${parent ? " ml-3" : ""}`}>
              <div
                className={`flex flex-wrap items-center gap-x-2 gap-y-1 flex-1 min-w-0${disabled ? " opacity-40" : ""}`}
                title={disabled && parent ? `${parent.label} is off` : undefined}
              >
                {c.kind === "choice" && c.options ? (
                  <>
                    <span className="text-caption text-white/60 truncate min-w-[6rem] flex-1">{c.label}</span>
                    {/* Swatches: a 20px dot in a 24px target (44px on touch,
                        spaced apart). The row grows to fit, so no target
                        overlaps a neighbouring row or swatch. */}
                    <div
                      role="radiogroup"
                      aria-label={c.label}
                      className={`flex items-center shrink-0 ${c.options.every((o) => o.swatch) ? "gap-1 pointer-coarse:gap-2" : "gap-1.5"}`}
                    >
                      {c.options.map((o, i) => {
                        const selected = Math.round(v) === i;
                        return (
                          <button
                            key={o.label}
                            role="radio"
                            aria-checked={selected}
                            aria-label={o.label}
                            title={o.label}
                            disabled={disabled}
                            onClick={() => set(c.id, i)}
                            className={o.swatch
                              ? "group/swatch h-6 w-6 pointer-coarse:h-11 pointer-coarse:w-11 flex items-center justify-center rounded-full shrink-0"
                              : `px-1.5 rounded text-caption ${selected ? "bg-cyan-400/20 text-cyan-200" : "text-white/40 hover:text-white/70"}`}
                          >
                            {o.swatch ? (
                              <span
                                aria-hidden
                                className={`h-5 w-5 rounded-full border ${selected ? "border-cyan-400 ring-1 ring-cyan-400/70" : "border-white/20 group-hover/swatch:border-white/50"}`}
                                style={{ backgroundColor: `rgb(${o.swatch.map((x) => Math.round(Math.min(1, x) * 255)).join(",")})` }}
                              />
                            ) : o.label}
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : c.kind === "toggle" ? (
                  <button
                    role="switch"
                    aria-checked={v > 0}
                    onClick={() => set(c.id, v > 0 ? 0 : 1)}
                    disabled={disabled}
                    className="flex items-center gap-2 flex-1 min-w-0 text-left"
                  >
                    {v > 0 ? (
                      <Eye className="h-3 w-3 text-cyan-400/70 shrink-0" />
                    ) : (
                      <EyeOff className="h-3 w-3 text-white/20 shrink-0" />
                    )}
                    <span className={`text-caption truncate ${v > 0 ? "text-white/70" : "text-white/30 line-through"}`}>
                      {c.label}
                    </span>
                  </button>
                ) : (
                  <>
                    {c.switch ? (
                      <button
                        role="switch"
                        aria-checked={!isOff(c)}
                        aria-label={c.label}
                        onClick={() => setOff(c.id, !isOff(c))}
                        disabled={disabled}
                        className="flex items-center gap-2 flex-1 min-w-0 text-left"
                      >
                        {isOff(c) ? (
                          <EyeOff className="h-3 w-3 text-white/20 shrink-0" />
                        ) : (
                          <Eye className="h-3 w-3 text-cyan-400/70 shrink-0" />
                        )}
                        <span className={`text-caption truncate ${isOff(c) ? "text-white/30 line-through" : "text-white/60"}`}>
                          {c.label}
                        </span>
                      </button>
                    ) : (
                      <span className="text-caption text-white/60 truncate min-w-0 flex-1">{c.label}</span>
                    )}
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={v}
                      disabled={disabled || isOff(c)}
                      aria-label={`${c.label} amount`}
                      onChange={(e) => set(c.id, parseFloat(e.target.value))}
                      className={`w-24 ${c.morphPair ? "h-11 touch-pan-y" : "h-1"} accent-cyan-400 shrink-0${isOff(c) ? " opacity-40" : ""}`}
                    />
                    <span className="text-caption text-white/30 w-8 text-right tabular-nums">
                      {Math.round(v * 100)}%
                    </span>
                  </>
                )}
              </div>
              {onToggleLock && (
                <LockButton locked={!!locks?.has(lockKey.style(c.id))} label={c.label} onToggle={() => onToggleLock(lockKey.style(c.id))} />
              )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Preset Bar ──────────────────────────────────────────────────────────────

export function PresetBar({
  presets,
  activePresetId,
  modified,
  onLoad,
  onSave,
  onSaveNew,
  onDelete,
  onRename,
}: {
  presets: ModelSettingsPreset[];
  activePresetId: string | null;
  modified: boolean;
  onLoad: (preset: ModelSettingsPreset) => void;
  onSave: (id: string) => void;
  onSaveNew: (name: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, name: string, description: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const activePreset = activePresetId
    ? presets.find((p) => p.id === activePresetId)
    : null;

  const handleCreate = useCallback(() => {
    if (newName.trim()) {
      onSaveNew(newName.trim());
      setNewName("");
      setCreating(false);
    }
  }, [newName, onSaveNew]);

  const handleRename = useCallback((id: string) => {
    if (editName.trim()) {
      onRename(id, editName.trim(), editDescription.trim());
      setEditingId(null);
      setEditName("");
    }
  }, [editName, editDescription, onRename]);

  return (
    <div className="flex flex-col gap-2">
      {/* Active preset indicator */}
      <div className="flex items-center gap-2">
        <FolderOpen className="h-3.5 w-3.5 text-white/30 shrink-0" />
        <span className="text-caption text-white/50">
          {activePreset ? (
            <>
              <span className="text-cyan-300">{activePreset.name}</span>
              {modified && <span className="text-amber-400/70 ml-1">(modified)</span>}
            </>
          ) : (
            <span className="italic">No outfit loaded</span>
          )}
        </span>
        {activePreset && modified && (
          <button
            onClick={() => onSave(activePreset.id)}
            className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded text-caption font-medium bg-amber-500/20 text-amber-300/90 hover:bg-amber-500/30 hover:text-amber-200 border border-amber-400/30 transition"
            title="Save current changes to this outfit"
          >
            <Save className="h-2.5 w-2.5" /> Save
          </button>
        )}
      </div>

      {/* Preset list */}
      {presets.length > 0 && (
        <div className="flex flex-col gap-0.5 rounded-lg border border-white/8 bg-black/20 p-1">
          {presets.map((p) => {
            const isActive = p.id === activePresetId;
            const isEditing = editingId === p.id;
            const isConfirmingDelete = confirmDeleteId === p.id;

            if (isEditing) {
              return (
                <div key={p.id} className="flex flex-col gap-1 px-2 py-1">
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRename(p.id);
                      if (e.key === "Escape") { setEditingId(null); setEditName(""); }
                    }}
                    autoFocus
                    className="flex-1 min-w-0 px-2 py-0.5 bg-black/40 border border-white/15 rounded text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
                  />
                  <button onClick={() => handleRename(p.id)} className="text-emerald-400/70 hover:text-emerald-400"><Check className="h-3 w-3" /></button>
                  <button onClick={() => { setEditingId(null); setEditName(""); }} className="text-white/40 hover:text-white/70"><X className="h-3 w-3" /></button>
                </div>
                  <input
                    type="text"
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRename(p.id);
                      if (e.key === "Escape") { setEditingId(null); setEditName(""); }
                    }}
                    maxLength={300}
                    placeholder="What it wears, e.g. brown blouse, skirt, socks"
                    aria-label="Outfit description"
                    className="w-full min-w-0 px-2 py-0.5 bg-black/40 border border-white/15 rounded text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
                  />
                </div>
              );
            }

            if (isConfirmingDelete) {
              return (
                <div key={p.id} className="flex items-center gap-2 px-2 py-1.5 bg-red-500/10 rounded">
                  <span className="text-caption text-red-300/80 flex-1">Delete &ldquo;{p.name}&rdquo;?</span>
                  <button
                    onClick={() => { onDelete(p.id); setConfirmDeleteId(null); }}
                    className="px-2 py-0.5 rounded text-caption font-medium bg-red-500/20 text-red-300 hover:bg-red-500/30 border border-red-400/30 transition"
                  >
                    Delete
                  </button>
                  <button
                    onClick={() => setConfirmDeleteId(null)}
                    className="text-white/40 hover:text-white/70"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            }

            return (
              <div
                key={p.id}
                className={`group flex items-center gap-1.5 px-2 py-1.5 rounded text-caption transition ${
                  isActive
                    ? "bg-cyan-500/15 text-cyan-200"
                    : "text-white/60 hover:bg-white/[0.04] hover:text-white/80"
                }`}
              >
                {/* Load button — the whole row */}
                <button
                  onClick={() => onLoad(p)}
                  className="flex-1 min-w-0 text-left truncate"
                  title={p.description ? `Load "${p.name}": ${p.description}` : `Load "${p.name}"`}
                >
                  <span className="block truncate">{p.name}</span>
                  <span className="block truncate text-white/35">{p.description || "No description. Tap Edit to add one."}</span>
                </button>

                {/* Actions: always visible, so they work on touch (TASK-3647) */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => { setEditingId(p.id); setEditName(p.name); setEditDescription(p.description ?? ""); }}
                    title="Rename or describe"
                    aria-label={`Edit ${p.name}`}
                    className="flex items-center gap-1 rounded border border-white/15 px-2 min-h-7 pointer-coarse:min-h-11 text-caption text-white/60 hover:bg-white/10 hover:text-white/85 transition"
                  >
                    <Pencil className="h-2.5 w-2.5" /> Edit
                  </button>
                  <button
                    onClick={() => setConfirmDeleteId(p.id)}
                    title="Delete"
                    aria-label={`Delete ${p.name}`}
                    className="flex items-center justify-center rounded min-h-7 min-w-7 pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-white/35 hover:bg-red-500/20 hover:text-red-300 transition"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create new */}
      {creating ? (
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreate();
              if (e.key === "Escape") { setCreating(false); setNewName(""); }
            }}
            placeholder="Outfit name…"
            autoFocus
            className="flex-1 min-w-0 px-2.5 py-1 bg-black/30 border border-white/10 rounded-lg text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
          />
          <button onClick={handleCreate} className="text-emerald-400/70 hover:text-emerald-400 p-1"><Check className="h-3.5 w-3.5" /></button>
          <button onClick={() => { setCreating(false); setNewName(""); }} className="text-white/40 hover:text-white/70 p-1"><X className="h-3.5 w-3.5" /></button>
        </div>
      ) : (
        <button
          onClick={() => { setCreating(true); setNewName(""); }}
          className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-caption text-cyan-400/60 hover:text-cyan-400 hover:bg-white/[0.04] border border-dashed border-white/10 hover:border-cyan-400/30 transition"
        >
          <Plus className="h-3 w-3" /> Save current as new outfit
        </button>
      )}

      <p className="text-caption text-white/20 leading-relaxed">
        Outfits save what&rsquo;s worn, shapes and colors. Changes auto-save to the model but not to an outfit; use Save to update it.
      </p>
    </div>
  );
}
