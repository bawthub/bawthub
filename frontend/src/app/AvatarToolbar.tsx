"use client";

import { useState, useRef, useEffect, type RefObject } from "react";
import {
  ChevronDown,
  ScrollText,
  SlidersVertical,
  Pencil,
  Check,
  X,
  Loader2,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  ExternalLink,
} from "lucide-react";
import { useAvatarStore } from "./useAvatarStore";
import { useMoreRoom } from "./system/opsStripVisibility";
import { useBotBySlug } from "@/lib/useBots";
import { botVoice } from "./chat/voice/botVoice";
import { useChatVoiceControls } from "./chat/useChatVoiceControls";
import { useSpeakToggle } from "./chat/voice/useSpeakToggle";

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
          // Touch: no autofocus, or the keyboard buries the grid (TASK-3308).
          autoFocus={typeof window === "undefined" || !window.matchMedia?.("(pointer: coarse)").matches}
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
// TASK-3135 layout A: bot/model chip, Full / Upper / Face, then the
// conversation and Studio buttons. Everything else lives in Studio.

const FRAMINGS: { label: string; names: string[]; id: string }[] = [
  { label: "Full", names: ["full body", "full"], id: "auto-full" },
  { label: "Upper", names: ["upper body", "upper"], id: "auto-upper" },
  { label: "Face", names: ["face"], id: "auto-face" },
];

function findFraming(presets: Preset[], f: (typeof FRAMINGS)[number]): Preset | undefined {
  return presets.find((p) => f.names.includes(p.name.trim().toLowerCase())) ?? presets.find((p) => p.id === f.id);
}

/**
 * TASK-3273: the on-screen bot's "Speak responses" switch, the same per-bot
 * toggle as chat's Voice row, so a silent avatar shows why and can be flipped.
 */
function AvatarSpeakButton({ bot }: { bot: string }) {
  const { bot: record, isLoading } = useBotBySlug(bot);
  const { voiceLoading, effectiveVoiceId } = useChatVoiceControls(bot, botVoice(record).voice, isLoading);
  const { enabled, toggle } = useSpeakToggle(bot);
  const canToggle = !voiceLoading && !!effectiveVoiceId;
  const on = canToggle && enabled;
  const label = !canToggle ? "Speak responses: no voice set" : on ? "Speak responses: on" : "Speak responses: off";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Speak responses"
      title={label}
      disabled={!canToggle}
      onClick={toggle}
      className={`${ICON_BTN} disabled:opacity-40 ${on ? "border-cyan-300/50 bg-slate-900/70 text-cyan-200" : "border-white/10 bg-slate-900/55 text-white/60 hover:text-white"}`}
    >
      {on ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
    </button>
  );
}

/**
 * TASK-3412: one tap folds both menus and hides running ops jobs, giving the
 * 3D view the room; tap again to put them back. Leaving the avatar view ends it.
 */
function MoreRoomButton() {
  const on = useMoreRoom((s) => s.active);
  const setActive = useMoreRoom((s) => s.setActive);
  useEffect(() => () => setActive(false), [setActive]);
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label="More room"
      title={on ? "Show menus and ops jobs" : "More room: fold menus and hide ops jobs"}
      onClick={() => setActive(!on)}
      className={`${ICON_BTN} ${on ? "border-cyan-300/50 bg-slate-900/70 text-cyan-200" : "border-white/10 bg-slate-900/55 text-white/75 hover:text-white"}`}
    >
      {on ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
    </button>
  );
}

const ICON_BTN = "inline-flex h-8 w-9 shrink-0 items-center justify-center rounded-[10px] border backdrop-blur-md transition-colors";

export default function AvatarToolbar({
  botLabel,
  models,
  currentModelPath,
  onModelSwitch,
  onModelRenamed,
  presets,
  activePreset,
  onPresetSelect,
  conversationOpen,
  onToggleConversation,
  studioOpen,
  onToggleStudio,
  speakBot,
}: {
  botLabel: string;
  models: ModelEntry[];
  currentModelPath: string;
  onModelSwitch: (path: string) => void;
  onModelRenamed?: (oldPath: string, newPath: string) => void;
  presets: Preset[];
  activePreset: Preset;
  onPresetSelect: (preset: Preset) => void;
  conversationOpen: boolean;
  /** Omitted when a pinned chat pane already shows the conversation. */
  onToggleConversation?: () => void;
  studioOpen: boolean;
  onToggleStudio: () => void;
  /** The bot whose replies the avatar speaks (call, pinned or selected). */
  speakBot: string;
}) {
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const modelPickerTriggerRef = useRef<HTMLButtonElement>(null);
  const currentModel = models.find((m) => m.path === currentModelPath);
  const [thumbOk, setThumbOk] = useState(true);
  const thumbKey = currentModelPath;
  const [prevThumbKey, setPrevThumbKey] = useState(thumbKey);
  if (prevThumbKey !== thumbKey) { setPrevThumbKey(thumbKey); setThumbOk(true); }

  const framing = (
    <div role="group" aria-label="Framing" className="inline-flex shrink-0 rounded-full border border-white/10 bg-slate-900/60 p-0.5 backdrop-blur-md">
      {FRAMINGS.map((f) => {
        const preset = findFraming(presets, f);
        const on = !!preset && preset.id === activePreset.id;
        return (
          <button
            key={f.label}
            type="button"
            disabled={!preset}
            aria-pressed={on}
            onClick={() => preset && onPresetSelect(preset)}
            className={`rounded-full px-2.5 py-1 text-caption transition-colors disabled:opacity-40 ${
              on ? "bg-cyan-300/15 text-cyan-100" : "text-slate-400 hover:text-white/80"
            }`}
          >
            {f.label}
          </button>
        );
      })}
    </div>
  );

  // A floating overlay like the reasoning drawer: it starts below the ops
  // jobs strip (--ops-strip-offset) as well as a below-bar event row, so a
  // running job never covers the toolbar on a phone (TASK-3304).
  return (
    <div
      className={`absolute top-0 left-0 right-0 ${modelPickerOpen ? "z-50" : "z-40"} pointer-events-none`}
      style={{ top: "calc(var(--app-nav-cover, var(--app-nav-height, 56px)) + var(--event-row-offset, 0px) + var(--ops-strip-offset, 0px))", right: "var(--app-bot-rail-width, 0px)" }}
    >
      <div
        className="flex items-center gap-2 py-2 pointer-events-auto"
        style={{ paddingLeft: "calc(0.75rem + var(--app-nav-tab-left, 0px))", paddingRight: "calc(0.75rem + var(--app-nav-tab-right, 0px))" }}
      >
        <div className="relative min-w-0">
          <button
            ref={modelPickerTriggerRef}
            type="button"
            onClick={() => setModelPickerOpen(!modelPickerOpen)}
            title="Change avatar model"
            className="flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-white/12 bg-slate-900/70 pl-1 pr-2.5 text-body text-slate-200 backdrop-blur-md hover:bg-slate-900/90"
          >
            {thumbOk ? (
              <img
                src={modelPhotoUrl(currentModelPath)}
                alt=""
                className="h-6 w-6 shrink-0 rounded-full object-cover object-top"
                onError={() => setThumbOk(false)}
              />
            ) : (
              <span className="h-6 w-6 shrink-0 rounded-full bg-gradient-to-br from-blue-600 to-indigo-900" />
            )}
            <span className="truncate max-w-[7rem] sm:max-w-[14rem]">
              {botLabel}
              {currentModel ? <span className="hidden text-white/40 sm:inline"> · {currentModel.name}</span> : null}
            </span>
            <ChevronDown className="h-3 w-3 shrink-0 text-white/40" />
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
        <span className="hidden sm:contents">{framing}</span>
        <div className="flex-1" />
        <span className="contents sm:hidden">{framing}</span>
        <MoreRoomButton />
        {speakBot && <AvatarSpeakButton bot={speakBot} />}
        {onToggleConversation && <button
          type="button"
          onClick={onToggleConversation}
          aria-pressed={conversationOpen}
          aria-label="Conversation"
          title="Conversation"
          className={`${ICON_BTN} ${conversationOpen ? "border-cyan-300/50 bg-slate-900/70 text-cyan-200" : "border-white/10 bg-slate-900/55 text-white/75 hover:text-white"}`}
        >
          <ScrollText className="h-4 w-4" />
        </button>}
        {speakBot && <a
          href={`/chat/${encodeURIComponent(speakBot)}`}
          target="_blank"
          rel="noopener"
          aria-label="Open chat in a new tab"
          title="Open chat in a new tab"
          className={`${ICON_BTN} border-white/10 bg-slate-900/55 text-white/75 hover:text-white`}
        >
          <ExternalLink className="h-4 w-4" />
        </a>}
        <button
          type="button"
          onClick={onToggleStudio}
          aria-pressed={studioOpen}
          aria-label="Studio"
          title="Studio"
          className={`${ICON_BTN} ${studioOpen ? "border-cyan-300/50 bg-slate-900/70 text-cyan-200" : "border-white/10 bg-slate-900/55 text-white/75 hover:text-white"}`}
        >
          <SlidersVertical className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
