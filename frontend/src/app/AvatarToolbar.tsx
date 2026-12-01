"use client";

import { useState, useRef, useEffect, type RefObject } from "react";
import {
  PanelLeft,
  ChevronDown,
  Volume2,
  StopCircle,
  Pencil,
  Check,
  X,
  Loader2,
} from "lucide-react";
import { useAvatarStore } from "./useAvatarStore";

// ─── Types ───────────────────────────────────────────────────────────────────

interface Preset {
  id: string;
  name: string;
  pos: [number, number, number];
  tgt: [number, number, number];
}

interface ModelEntry {
  name: string;
  path: string;
  hasPhoto: boolean;
}

/** Derive the photo URL for a model path (must match API logic). */
function modelPhotoUrl(modelPath: string): string {
  const rel = modelPath.replace(/^\/models\//, "");
  const noExt = rel.replace(/\.[^/.]+$/, "");
  return `/model-photos/${noExt.replace(/\//g, "__")}.jpg`;
}

function ModelCard({
  model,
  active,
  onSelect,
  onRename,
}: {
  model: ModelEntry;
  active: boolean;
  onSelect: () => void;
  onRename: () => void;
}) {
  const version = useAvatarStore((s) => s.photoVersions[model.path]);
  const hasKnownPhoto = model.hasPhoto || version !== undefined;
  const [photoOk, setPhotoOk] = useState(hasKnownPhoto);
  const ext = model.path.split(".").pop()?.toUpperCase() ?? "";
  const baseUrl = modelPhotoUrl(model.path);
  const photoSrc = version ? `${baseUrl}?v=${version}` : baseUrl;

  // Reset photoOk during render when its inputs change. This is the React-
  // recommended "Adjusting state when a prop changes" pattern and avoids the
  // cascading-render flagged by react-hooks/set-state-in-effect.
  const photoResetKey = `${model.hasPhoto ? 1 : 0}|${version ?? -1}`;
  const [prevPhotoResetKey, setPrevPhotoResetKey] = useState(photoResetKey);
  if (prevPhotoResetKey !== photoResetKey) {
    setPrevPhotoResetKey(photoResetKey);
    setPhotoOk(model.hasPhoto || version !== undefined);
  }

  return (
    <div className="relative group">
      <button
        onClick={onSelect}
        className={`w-full flex flex-col rounded-xl overflow-hidden border transition-all ${
          active
            ? "border-cyan-400/60 shadow-lg shadow-cyan-500/20"
            : "border-white/10 hover:border-white/30"
        }`}
      >
        {/* Photo area */}
        <div className="relative w-full aspect-[3/4] bg-gradient-to-b from-slate-800 to-slate-900 overflow-hidden">
          {photoOk && (

            <img
              src={photoSrc}
              alt={model.name}
              className="absolute inset-0 w-full h-full object-cover object-top"
              onError={() => setPhotoOk(false)}
            />
          )}
          {!photoOk && (
            <div className="absolute inset-0 flex items-center justify-center">
              <span className="text-white/10 text-display font-bold">{model.name.charAt(0).toUpperCase()}</span>
            </div>
          )}
          {active && (
            <div className="absolute inset-0 ring-2 ring-inset ring-cyan-400/50 rounded-xl pointer-events-none" />
          )}
        </div>
        {/* Name bar */}
        <div className={`px-2 py-1.5 ${active ? "bg-cyan-500/20" : "bg-black/40"}`}>
          <p className="text-caption font-medium truncate text-left text-white/80">{model.name}</p>
          <p className="text-caption font-mono text-white/25 text-left">{ext}</p>
        </div>
      </button>
      {/* Rename button */}
      <button
        onClick={(e) => { e.stopPropagation(); onRename(); }}
        title="Rename"
        className="absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100 transition-opacity rounded-md bg-black/60 border border-white/15 p-1 text-white/50 hover:text-white/90"
      >
        <Pencil className="h-3 w-3" />
      </button>
    </div>
  );
}

function ModelPickerDropdown({
  models,
  currentPath,
  onModelSwitch,
  onClose,
  onModelRenamed,
  triggerRef,
}: {
  models: ModelEntry[];
  currentPath: string;
  onModelSwitch: (path: string) => void;
  onClose: () => void;
  /** The toggle button; its own click handles closing, so outside-mousedown must ignore it. */
  triggerRef?: RefObject<HTMLElement | null>;
  onModelRenamed?: (oldPath: string, newPath: string) => void;
}) {
  const { renameModel } = useAvatarStore();
  const [search, setSearch] = useState("");
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const handleRenameConfirm = async () => {
    if (!editingPath || !editName.trim() || renaming) return;
    setRenaming(true);
    const result = await renameModel(editingPath, editName.trim());
    setRenaming(false);
    if (result) {
      onModelRenamed?.(editingPath, result.path);
      setEditingPath(null);
      setEditName("");
    }
  };

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef?.current?.contains(target)) return;
      if (ref.current && !ref.current.contains(target)) onClose();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose, triggerRef]);

  const filtered = search
    ? models.filter((m) => m.name.toLowerCase().includes(search.toLowerCase()))
    : models;

  return (
    <div
      ref={ref}
      className="absolute top-full left-0 mt-1 w-[420px] max-w-[calc(100vw-1rem)] rounded-xl border border-white/15 bg-black/85 backdrop-blur-xl shadow-2xl shadow-black/50 z-50 overflow-hidden"
    >
      <div className="p-2 border-b border-white/10">
        <input
          type="text"
          placeholder="Search models…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          autoFocus
          className="w-full px-2.5 py-1.5 bg-black/30 border border-white/10 rounded-lg text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
        />
      </div>

      {/* Inline rename row */}
      {editingPath && (
        <div className="flex items-center gap-1 px-2 py-1.5 border-b border-white/10 bg-black/30">
          <span className="text-caption text-white/40 shrink-0">Rename:</span>
          <input
            type="text"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleRenameConfirm();
              if (e.key === "Escape") { setEditingPath(null); setEditName(""); }
            }}
            autoFocus
            disabled={renaming}
            className="flex-1 min-w-0 px-2 py-0.5 bg-black/40 border border-white/15 rounded text-caption text-white focus:outline-none focus:border-cyan-500/50 disabled:opacity-50"
          />
          <button onClick={() => void handleRenameConfirm()} disabled={renaming} className="text-emerald-400/70 hover:text-emerald-400 disabled:opacity-40 p-0.5">
            {renaming ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
          </button>
          <button onClick={() => { setEditingPath(null); setEditName(""); }} disabled={renaming} className="text-white/40 hover:text-white/70 p-0.5">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <div className="max-h-[480px] overflow-y-auto p-2">
        {filtered.length > 0 ? (
          <div className="grid grid-cols-3 gap-2">
            {filtered.map((m) => (
              <ModelCard
                key={m.path}
                model={m}
                active={m.path === currentPath}
                onSelect={() => { onModelSwitch(m.path); onClose(); }}
                onRename={() => { setEditingPath(m.path); setEditName(m.name); }}
              />
            ))}
          </div>
        ) : (
          <p className="text-caption text-white/30 text-center py-6">No models found</p>
        )}
      </div>
    </div>
  );
}

// ─── Main Toolbar ───────────────────────────────────────────────────────────

export default function AvatarToolbar({
  panelOpen,
  onTogglePanel,
  models,
  currentModelPath,
  onModelSwitch,
  onModelRenamed,
  presets,
  activePreset,
  onPresetSelect,
  isSpeaking,
  amplitude,
  canSpeak,
  onSpeak,
  onStopSpeak,
}: {
  panelOpen: boolean;
  onTogglePanel: () => void;
  models: ModelEntry[];
  currentModelPath: string;
  onModelSwitch: (path: string) => void;
  onModelRenamed?: (oldPath: string, newPath: string) => void;
  presets: Preset[];
  activePreset: Preset;
  onPresetSelect: (preset: Preset) => void;
  isSpeaking: boolean;
  amplitude: number;
  canSpeak: boolean;
  onSpeak: () => void;
  onStopSpeak: () => void;
}) {
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const modelPickerTriggerRef = useRef<HTMLButtonElement>(null);
  const currentModel = models.find((m) => m.path === currentModelPath);
  const ext = currentModelPath.split(".").pop()?.toUpperCase() ?? "";

  return (
    <div
      className="absolute top-0 left-0 right-0 z-40 pointer-events-none"
      style={{ top: "var(--app-nav-height, 56px)" }}
    >
      <div className="flex items-center gap-2 px-3 py-2 pointer-events-auto">
        {/* Panel toggle */}
        <button
          onClick={onTogglePanel}
          className={`rounded-lg border p-1.5 transition-all backdrop-blur-md shrink-0 ${
            panelOpen
              ? "bg-cyan-500/20 border-cyan-400/50 text-cyan-200"
              : "bg-black/40 border-white/15 text-white/50 hover:bg-black/60 hover:text-white/90"
          }`}
          title="Toggle controls panel"
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        {/* Model picker */}
        <div className="relative">
          <button
            ref={modelPickerTriggerRef}
            onClick={() => setModelPickerOpen(!modelPickerOpen)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/15 text-caption text-white/70 hover:bg-black/60 hover:text-white/90 backdrop-blur-md transition-all"
          >
            <span className="truncate max-w-[120px]">{currentModel?.name ?? "Model"}</span>
            <span className="text-caption font-mono text-white/30">{ext}</span>
            <ChevronDown className="h-3 w-3 text-white/30" />
          </button>
          {modelPickerOpen && (
            <ModelPickerDropdown
              models={models}
              currentPath={currentModelPath}
              onModelSwitch={onModelSwitch}
              onClose={() => setModelPickerOpen(false)}
              onModelRenamed={onModelRenamed}
              triggerRef={modelPickerTriggerRef}
            />
          )}
        </div>

        {/* Camera preset pills — hidden on phones (they clip off-screen there);
            the same presets live in the sheet's Camera tab. Shown sm+ where the
            row has room to scroll. */}
        <div className="hidden sm:flex items-center gap-1 overflow-x-auto">
          {presets.map((p) => (
            <button
              key={p.id}
              onClick={() => onPresetSelect(p)}
              className={`px-2.5 py-1 rounded-lg text-caption font-medium transition-all backdrop-blur-md border whitespace-nowrap shrink-0 ${
                activePreset.id === p.id
                  ? "bg-cyan-500/30 border-cyan-400/70 text-cyan-200"
                  : "bg-black/30 border-white/10 text-white/50 hover:border-white/30 hover:text-white/80"
              }`}
            >
              {p.name}
            </button>
          ))}
        </div>

        {/* Spacer — desktop only. On phones the bot rail owns the top-right
            corner (it's sacred, everything bends to it), so we DON'T push the
            speak/stop cluster out to the right edge where the rail would cover
            it; it stays left, right after the model picker. */}
        <div className="hidden sm:block flex-1" />

        {/* Speaking indicator + TTS replay */}
        <div className="flex items-center gap-2 shrink-0">
          {isSpeaking && (
            <div className="flex gap-0.5 items-end h-4">
              {[0.4, 0.65, 1, 0.8, 0.5].map((h, i) => (
                <div
                  key={i}
                  className="w-0.5 bg-cyan-400 rounded-full"
                  style={{ height: `${Math.max(2, amplitude * h * 16)}px`, transition: "height 60ms" }}
                />
              ))}
            </div>
          )}
          <button
            onClick={isSpeaking ? onStopSpeak : onSpeak}
            disabled={!isSpeaking && !canSpeak}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-caption font-medium transition-all backdrop-blur-md border ${
              isSpeaking
                ? "bg-cyan-500/20 border-cyan-400/50 text-cyan-300"
                : "bg-black/40 border-white/15 text-white/50 hover:bg-black/60 hover:text-white/90"
            } disabled:opacity-40`}
            title={isSpeaking ? "Stop speaking" : canSpeak ? "Replay latest response" : "No response to speak"}
          >
            {isSpeaking ? <StopCircle className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{isSpeaking ? "Stop" : "Speak"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
