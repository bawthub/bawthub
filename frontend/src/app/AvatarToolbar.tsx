"use client";

import { useState, useRef, useEffect, useLayoutEffect, type RefObject, type ReactNode } from "react";
import {
  ChevronDown,
  ScrollText,
  SlidersVertical,
  Pencil,
  Pin,
  Check,
  X,
  Loader2,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  ExternalLink,
  Bone,
  Clapperboard,
  MessageSquareText,
  MoreHorizontal,
  Activity,
} from "lucide-react";
import FeedbackList, { type FeedbackClip } from "./feedback/FeedbackList";
import { getActiveMotion, requestClipHold, shownClips } from "./avatar/clipReview/activeMotion";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useAvatarStore } from "./useAvatarStore";
import { useBesideBotStrip } from "@/app/(app)/botStrip";
import { useMoreRoom } from "./system/opsStripVisibility";
import { useBotBySlug, type BotRecord } from "@/lib/useBots";
import { avatarWearers } from "@/lib/avatarPins";
import { getPalette } from "@/lib/botColorUtils";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { Button } from "@/lib/ui";
import { storeFile } from "./avatar/lookFile";
import { AvatarThumb, modelPhotoUrl } from "./avatar/AvatarThumb";
import type { BotAvatar } from "./avatar/useBotAvatar";
import { botVoice } from "./chat/voice/botVoice";
import { useChatVoiceControls } from "./chat/useChatVoiceControls";
import { useSpeakToggle } from "./chat/voice/useSpeakToggle";
import { saveMotionRecordingFromUi, SAVE_MOTION_HOTKEY } from "./avatar/useMotionRecorder";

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

function ModelCard({
  model,
  active,
  isDefault,
  wearers,
  onSelect,
  onRename,
}: {
  model: ModelEntry;
  active: boolean;
  /** What a bot with nothing pinned wears. */
  isDefault: boolean;
  /** The bots wearing it. */
  wearers: readonly BotRecord[];
  onSelect: () => void;
  onRename: () => void;
}) {
  const version = useAvatarStore((s) => s.photoVersions[model.path]);
  const hasKnownPhoto = model.hasPhoto || version !== undefined;
  const [photoOk, setPhotoOk] = useState(hasKnownPhoto);
  const colors = useBotColors();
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
    <div className="relative group min-w-0">
      <button
        onClick={onSelect}
        aria-pressed={active}
        className={`h-full w-full flex flex-col rounded-xl overflow-hidden border transition-all ${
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
              <span className="text-white/80 text-display font-bold">{model.name.charAt(0).toUpperCase()}</span>
            </div>
          )}
          {active && (
            <>
              <div className="absolute inset-0 ring-2 ring-inset ring-cyan-400/50 rounded-xl pointer-events-none" />
              <span className="absolute left-1.5 top-1.5 rounded-full border border-cyan-300 bg-cyan-900 p-0.5 text-cyan-100"><Check aria-hidden className="h-3 w-3" /></span>
            </>
          )}
        </div>
        {/* Name bar */}
        <div className={`w-full flex-1 px-1 py-1 text-left text-caption ${active ? "bg-cyan-500/20" : "bg-black/40"}`}>
          <p title={model.name} className="font-medium truncate text-white/80">{model.name}</p>
          {isDefault && <p className="text-cyan-200/90 pointer-coarse:absolute pointer-coarse:top-12 pointer-coarse:left-1 pointer-coarse:rounded pointer-coarse:bg-slate-950/90 pointer-coarse:px-1">Default</p>}
          <div title={wearers.map((bot) => bot.name).join(", ") || undefined} className="mt-0.5 flex flex-col items-start gap-0.5 text-white/65">
            {wearers.slice(0, WEARERS_SHOWN).map((bot) => (
              <BotChip key={bot.slug} name={bot.name} avatar={bot.avatar} avatarRender={bot.avatar_render}
                palette={getPalette(colors, bot.display_color ?? bot.color)} size="xs" variant="plain" uppercase={false} truncateName />
            ))}
            {wearers.length > WEARERS_SHOWN && <span>+{wearers.length - WEARERS_SHOWN} more</span>}
            {!wearers.length && <span>Not assigned</span>}
          </div>
        </div>
      </button>
      {/* Rename button */}
      <button
        onClick={(e) => { e.stopPropagation(); onRename(); }}
        title="Rename"
        aria-label={`Rename ${model.name}`}
        // Touch: a full-size target round the small badge, or a near miss switches the avatar.
        className="absolute top-1.5 right-1.5 pointer-coarse:top-0 pointer-coarse:right-0 pointer-coarse:flex pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:items-start pointer-coarse:justify-end pointer-coarse:p-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity rounded-md text-white/50 hover:text-white/90"
      >
        <span className="block rounded-md bg-black/60 border border-white/15 p-1"><Pencil className="h-3 w-3" /></span>
      </button>
    </div>
  );
}

/** Bots named on a card before it counts the rest. */
const WEARERS_SHOWN = 2;

function ModelPickerDropdown({
  avatar,
  bots,
  botSlug,
  botName,
  models,
  currentPath,
  onModelSwitch,
  onClose,
  onModelRenamed,
  triggerRef,
}: {
  avatar: BotAvatar;
  bots: readonly BotRecord[];
  /** The bot being dressed; "" when there is none, so nothing can be pinned. */
  botSlug: string;
  botName: string;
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

  const input = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => () => upload.current?.abort(), []);
  useLayoutEffect(() => {
    const grid = ref.current?.querySelector<HTMLElement>("[data-model-grid]");
    const card = grid?.querySelector<HTMLElement>('button[aria-pressed="true"]')?.parentElement;
    if (grid && card) grid.scrollTop = card.offsetTop - (grid.clientHeight - card.offsetHeight) / 2;
  }, [currentPath, models.length, search]);
  async function add(file: File) {
    const controller = new AbortController();
    upload.current = controller;
    setBusy(true);
    setError("");
    try {
      const path = await storeFile(file, controller.signal);
      if (!controller.signal.aborted) {
        setSearch("");
        onModelSwitch(path);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Couldn’t add this file. Try again.");
    } finally { setBusy(false); }
  }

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
  useOverlayEscape(true, onClose);
  useBackClosesViewer();

  const filtered = search
    ? models.filter((m) => m.name.toLowerCase().includes(search.toLowerCase()))
    : models;
  const { pins, pin, trying, defaultPath } = avatar;
  const nameOf = (path: string) => models.find((m) => m.path === path)?.name ?? path.split("/").pop() ?? path;

  return (
    <div
      ref={ref}
      // Placed by the toolbar row, so it fits the avatar's pane beside a pinned chat.
      className="absolute top-full inset-x-3 -mt-1 flex pointer-coarse:top-auto pointer-coarse:bottom-[calc(100%_+_var(--app-nav-cover,56px)_+_var(--event-row-offset,0px)_+_var(--ops-strip-offset,0px)_-_100dvh_+_12px)] pointer-coarse:max-h-[60dvh] max-h-[calc(100dvh_-_var(--app-nav-cover,56px)_-_var(--event-row-offset,0px)_-_var(--ops-strip-offset,0px)_-_70px)] max-w-[440px] flex-col rounded-xl border border-white/15 bg-black/85 backdrop-blur-xl shadow-2xl shadow-black/50 z-50 overflow-hidden"
    >
      <div className="shrink-0 p-2 border-b border-white/10">
        <div className="mb-2 px-1 pointer-coarse:mb-0">
          <div className="flex items-center justify-between gap-2">
            <h2 className="min-w-0 truncate text-body font-semibold text-white">Avatar for {botName}</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/60 hover:bg-white/10 hover:text-white pointer-coarse:h-11 pointer-coarse:w-11">
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="text-label leading-snug text-slate-300 pointer-coarse:sr-only">
            {pin ? `Pinned: ${nameOf(pin)}.` : `Default: ${nameOf(defaultPath)}.`} Try another without changing the default.
          </p>
        </div>
        <div className="flex gap-2">
        <input ref={input} type="file" hidden accept=".vrm,.glb" onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void add(file);
        }} />
        <input
          type="text"
          placeholder="Search models…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          // Touch: no autofocus, or the keyboard buries the grid (TASK-3308).
          autoFocus={typeof window === "undefined" || !window.matchMedia?.("(pointer: coarse)").matches}
          className="min-w-0 flex-1 px-2.5 py-1.5 bg-black/30 border border-white/10 rounded-lg text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
        />
        <Button disabled={busy} title="Add a .vrm or .glb file" className="shrink-0 pointer-coarse:min-h-11" onClick={() => input.current?.click()}>{busy ? "Adding…" : "Add your own"}</Button>
        </div>
        {error && <p role="alert" className="text-label text-rose-200">{error}</p>}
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
              if (e.key === "Escape") { e.preventDefault(); setEditingPath(null); setEditName(""); }
            }}
            autoFocus
            disabled={renaming}
            className="flex-1 min-w-0 px-2 py-0.5 bg-black/40 border border-white/15 rounded text-caption text-white focus:outline-none focus:border-cyan-500/50 disabled:opacity-50"
          />
          <button onClick={() => void handleRenameConfirm()} disabled={renaming} aria-label="Save name" className="flex shrink-0 items-center justify-center pointer-coarse:h-11 pointer-coarse:w-11 text-emerald-400/70 hover:text-emerald-400 disabled:opacity-40 p-0.5">
            {renaming ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
          </button>
          <button onClick={() => { setEditingPath(null); setEditName(""); }} disabled={renaming} aria-label="Cancel rename" className="flex shrink-0 items-center justify-center pointer-coarse:h-11 pointer-coarse:w-11 text-white/40 hover:text-white/70 p-0.5">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <div className="relative max-h-[min(520px,55dvh)] overflow-y-auto overscroll-contain p-2" data-model-grid="">
        {filtered.length > 0 ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(4.8rem,1fr))] gap-2 pointer-coarse:grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] pointer-coarse:gap-1">
            {filtered.map((m) => (
              <ModelCard
                key={m.path}
                model={m}
                active={m.path === currentPath}
                isDefault={m.path === defaultPath}
                wearers={avatarWearers(m.path, bots, pins, defaultPath, botSlug)}
                onSelect={() => { upload.current?.abort(); setError(""); onModelSwitch(m.path); }}
                onRename={() => { setEditingPath(m.path); setEditName(m.name); }}
              />
            ))}
          </div>
        ) : (
          <p className="text-caption text-white/30 text-center py-6">No models found</p>
        )}
      </div>
      {botSlug && (
        <div className="flex shrink-0 gap-1 border-t border-white/10 p-2">
          <Button disabled={busy} className="min-h-9 min-w-0 flex-1 pointer-coarse:min-h-11" onClick={() => { avatar.setDefault(currentPath); onClose(); }}>Set as default</Button>
          {(!pin || trying) && (
            <Button disabled={busy} variant="accent" className="min-h-9 min-w-0 flex-1 pointer-coarse:min-h-11" onClick={() => { avatar.pinTo(currentPath); onClose(); }}>
              <Pin aria-hidden className="h-3.5 w-3.5 shrink-0" /><span className="truncate">Pin to {botName}</span>
            </Button>
          )}
          {pin && (
            <Button className="min-h-9 min-w-0 flex-1 pointer-coarse:min-h-11" onClick={() => { avatar.unpin(); onClose(); }}>
              Unpin
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Main Toolbar ───────────────────────────────────────────────────────────
// TASK-3135 layout A: bot/model chip, Full / Upper / Face, then the
// conversation and Studio buttons. Everything else lives in Studio.

export const FRAMINGS: { label: string; names: string[]; id: string }[] = [
  { label: "Full", names: ["full body", "full"], id: "auto-full" },
  { label: "Upper", names: ["upper body", "upper"], id: "auto-upper" },
  { label: "Face", names: ["face"], id: "auto-face" },
];

export function findFraming(presets: Preset[], f: (typeof FRAMINGS)[number]): Preset | undefined {
  return presets.find((p) => f.names.includes(p.name.trim().toLowerCase())) ?? presets.find((p) => p.id === f.id);
}

/**
 * TASK-3273: the on-screen bot's "Speak responses" switch, the same per-bot
 * toggle as chat's Voice row, so a silent avatar shows why and can be flipped.
 */
function AvatarSpeakButton({ bot, asMenuItem = false }: { bot: string; asMenuItem?: boolean }) {
  const { bot: record, isLoading } = useBotBySlug(bot);
  const { voiceLoading, effectiveVoiceId } = useChatVoiceControls(bot, botVoice(record).voice, isLoading);
  const { enabled, toggle } = useSpeakToggle(bot);
  const canToggle = !voiceLoading && !!effectiveVoiceId;
  const on = canToggle && enabled;
  const label = !canToggle ? "Speak responses: no voice set" : on ? "Speak responses: on" : "Speak responses: off";
  if (asMenuItem) return (
    <MenuRow role="menuitemcheckbox" checked={on} disabled={!canToggle} onClick={toggle} title={label}
      icon={on ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}>
      {canToggle ? "Speak responses" : "Speak responses (no voice)"}
    </MenuRow>
  );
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
function MoreRoomButton({ asMenuItem = false }: { asMenuItem?: boolean }) {
  const on = useMoreRoom((s) => s.active);
  const setActive = useMoreRoom((s) => s.setActive);
  if (asMenuItem) return (
    <MenuRow role="menuitemcheckbox" checked={on} onClick={() => setActive(!on)}
      icon={on ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}>
      More room
    </MenuRow>
  );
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

/**
 * TASK-3646: the feedback list, opened from the avatar toolbar. The clip
 * playing when it opens is "This clip"; Loop on an idle clip's row loops it.
 * Shared with the desktop window's top bar.
 */
export function ClipFeedbackHistory({ modelPath, onDone }: { modelPath: string; onDone: () => void }) {
  const [clip] = useState<FeedbackClip | null>(() => {
    const now = shownClips(getActiveMotion()).current;
    return now ? { modelPath, clipId: now.clipId, label: now.label } : null;
  });
  // Stays open when this viewer can't loop the clip (another model's pack, or none loaded).
  return <FeedbackList page="/avatar" clip={clip} onLoop={(clipId) => { if (requestClipHold(clipId)) onDone(); }} />;
}

function FeedbackButton({ modelPath, open, setOpen, folded = false }: { modelPath: string; open: boolean; setOpen: (fn: (o: boolean) => boolean) => void; folded?: boolean }) {
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: PointerEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(() => false); };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, setOpen]);
  useOverlayEscape(open, () => setOpen(() => false));
  return (
    <div ref={boxRef} className={folded ? "contents" : "shrink-0"}>
      {!folded && <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-pressed={open}
        aria-expanded={open}
        aria-label="Feedback"
        title="Feedback list"
        className={`inline-flex h-8 w-9 shrink-0 items-center justify-center gap-1.5 rounded-[10px] border text-caption group-data-[wide]/bar:w-auto group-data-[wide]/bar:px-2.5 backdrop-blur-md transition-colors ${open ? "border-cyan-300/50 bg-cyan-300/15 text-cyan-100" : "border-white/10 bg-slate-900/55 text-white/75 hover:text-white"}`}
      >
        <MessageSquareText className="h-4 w-4" />
        <span className="hidden group-data-[wide]/bar:inline">Feedback</span>
      </button>}
      {open && (
        <div data-clip-feedback-history="" role="dialog" aria-label="Feedback"
          // Placed by the toolbar row, like the model picker.
          className="absolute top-full right-3 z-50 -mt-1 w-[min(22rem,calc(100%-1.5rem))] max-h-[60vh] overflow-y-auto rounded-xl border border-white/10 bg-slate-950/95 p-2 shadow-xl backdrop-blur-md">
          <ClipFeedbackHistory modelPath={modelPath} onDone={() => setOpen(() => false)} />
        </div>
      )}
    </div>
  );
}

/** TASK-3656: one labelled row in the toolbar's ⋯ menu (44px tall for touch). */
function MenuRow({ icon, children, onClick, checked, disabled, title, role = "menuitem", href }: {
  icon: ReactNode; children: ReactNode; onClick?: () => void; checked?: boolean; disabled?: boolean; title?: string;
  role?: "menuitem" | "menuitemcheckbox"; href?: string;
}) {
  const cls = `flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-body disabled:opacity-40 ${checked ? "text-cyan-200" : "text-slate-200"} hover:bg-white/10`;
  if (href) return <a role={role} href={href} target="_blank" rel="noopener" title={title} className={cls}>{icon}<span>{children}</span></a>;
  return (
    <button type="button" role={role} aria-checked={role === "menuitemcheckbox" ? !!checked : undefined} disabled={disabled} title={title} onClick={onClick} className={cls}>
      {icon}<span className="flex-1">{children}</span>
    </button>
  );
}

/** Fold order when the row doesn't fit: first entry folds first. Studio never folds.
 *  "tight" folds nothing; it trims the spacing on a small phone in More room (TASK-4188). */
const FOLD_ORDER = ["openChat", "moreRoom", "clipBar", "feedback", "conversation", "speak", "pose", "tight"] as const;
type FoldKey = (typeof FOLD_ORDER)[number];

/** Row width (px) from which buttons show their words. The row's own width, not
 *  the window's: beside a pinned chat it can be phone-narrow (TASK-4148). */
const WIDE_ROW = 476;

/** Room for the buttons. Without the padding, which grows in More room to clear the reopen tabs. */
function innerWidth(row: HTMLElement): number {
  const style = getComputedStyle(row);
  return Math.round(row.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0));
}

const ICON_BTN = "inline-flex h-8 w-9 shrink-0 items-center justify-center rounded-[10px] border backdrop-blur-md transition-colors";

export default function AvatarToolbar({
  barRef,
  botLabel,
  models,
  currentModelPath,
  onModelSwitch,
  avatar,
  bots,
  onModelRenamed,
  presets,
  activePreset,
  onPresetSelect,
  conversationOpen,
  onToggleConversation,
  studioOpen,
  onToggleStudio,
  speakBot,
  posing = false,
  onTogglePose,
  clipBarOn = true,
  onToggleClipBar,
  pickerOpen,
  onModelPickerOpen,
}: {
  /** Spans from the page's top to the toolbar's bottom, so its height says how much they cover. */
  barRef?: RefObject<HTMLDivElement | null>;
  botLabel: string;
  models: ModelEntry[];
  currentModelPath: string;
  onModelSwitch: (path: string) => void;
  /** TASK-4741: what `speakBot` wears, and pinning it. */
  avatar: BotAvatar;
  bots: readonly BotRecord[];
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
  /** TASK-3511: pose mode is on. */
  posing?: boolean;
  /** Omitted when the model can't be posed (not a VRM, or still loading). */
  onTogglePose?: () => void;
  /** TASK-3653: the idle clip bar's on/off switch. */
  clipBarOn?: boolean;
  onToggleClipBar?: () => void;
  /** The avatar list opened or closed. */
  pickerOpen?: boolean;
  onModelPickerOpen?: (open: boolean) => void;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const modelPickerOpen = pickerOpen ?? localOpen;
  const setModelPickerOpen = onModelPickerOpen ?? setLocalOpen;
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const modelPickerTriggerRef = useRef<HTMLButtonElement>(null);
  const currentModel = models.find((m) => m.path === currentModelPath);
  const pinned = !!avatar.pin && !avatar.trying;

  // TASK-3656: fold low-use buttons into ⋯ by measured fit, so Pose and Studio stay on screen.
  // Each resize restarts at nothing folded; the layout effect folds one more per pass until it fits.
  const rowRef = useRef<HTMLDivElement>(null);
  const pickerWrapRef = useRef<HTMLDivElement>(null);
  const [foldCount, setFoldCount] = useState(0);
  // In state so a narrower row is measured again even when nothing was folded,
  // as when the chat opens beside the avatar (TASK-3932).
  const [rowWidth, setRowWidth] = useState(0);
  // Leaving the avatar view ends More room (here, not in the button, which unmounts when it folds).
  const setMoreRoom = useMoreRoom((s) => s.setActive);
  useBesideBotStrip("menu");
  useEffect(() => () => setMoreRoom(false), [setMoreRoom]);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const overflowRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return undefined;
    let lastW = innerWidth(row);
    setRowWidth(lastW);
    const ro = new ResizeObserver(() => {
      const width = innerWidth(row);
      if (width === lastW) return;
      lastW = width;
      setRowWidth(lastW);
      setFoldCount(0);
    });
    ro.observe(row);
    return () => ro.disconnect();
  }, []);
  // What's on the row changed (pose mode, model, bot): fit again from nothing folded.
  const fitKey = [posing, botLabel, currentModelPath, speakBot, !!onTogglePose, !!onToggleClipBar, !!onToggleConversation].join("|");
  const [prevFitKey, setPrevFitKey] = useState(fitKey);
  if (prevFitKey !== fitKey) { setPrevFitKey(fitKey); setFoldCount(0); }
  useLayoutEffect(() => {
    const row = rowRef.current;
    const wrap = pickerWrapRef.current;
    if (!row || !rowWidth || foldCount >= FOLD_ORDER.length) return;
    // The name inside the chip truncates itself, so measure the label: it keeps at least ~5rem
    // (or its whole text if shorter) before another button folds.
    const label = wrap?.querySelector<HTMLElement>("span.truncate");
    // Pose stays on the row until something would really be cut off.
    const squeezed = foldCount < FOLD_ORDER.indexOf("pose") && !!label && label.clientWidth + 1 < Math.min(label.scrollWidth, 80);
    // Past the padding counts too: a reopen tab sits there in More room, and scrollWidth misses it.
    const edge = row.getBoundingClientRect().right - (parseFloat(getComputedStyle(row).paddingRight) || 0);
    const last = row.lastElementChild?.getBoundingClientRect().right ?? 0;
    if (last > edge + 1 || squeezed) setFoldCount((c) => c + 1);
  }, [foldCount, fitKey, rowWidth]);
  const folded = new Set<FoldKey>(FOLD_ORDER.slice(0, foldCount));
  const anyFolded = FOLD_ORDER.some((k) => folded.has(k) && (
    k === "openChat" || k === "speak" ? !!speakBot : k === "clipBar" ? !!onToggleClipBar : k === "conversation" ? !!onToggleConversation : k === "feedback" ? !!currentModelPath : k === "pose" ? !!onTogglePose : k !== "tight"));
  useEffect(() => {
    if (!overflowOpen) return undefined;
    const onDown = (e: PointerEvent) => { if (!overflowRef.current?.contains(e.target as Node)) setOverflowOpen(false); };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [overflowOpen]);
  useOverlayEscape(overflowOpen, () => setOverflowOpen(false));
  const closeAnd = (fn: () => void) => () => { setOverflowOpen(false); fn(); };

  // Pose mode frames both figures itself, so the framing presets would do nothing.
  const framing = posing ? null : (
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
            className={`rounded-full px-2 py-1 text-caption transition-colors disabled:opacity-40 group-data-[wide]/bar:px-2.5 group-data-[tight]/bar:px-1.5 ${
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
      ref={barRef}
      data-typing-fold=""
      className={`absolute top-0 left-0 right-0 ${modelPickerOpen || feedbackOpen || overflowOpen ? "z-50" : "z-40"} pointer-events-none`}
      style={{ paddingTop: "calc(var(--app-nav-cover, var(--app-nav-height, 56px)) + var(--event-row-offset, 0px) + var(--ops-strip-offset, 0px))", right: "var(--app-bot-row-clear, 0px)", transition: "var(--typing-fold-transition)" }}
    >
      <div
        ref={rowRef}
        data-wide={rowWidth >= WIDE_ROW ? "" : undefined}
        data-tight={folded.has("tight") ? "" : undefined}
        className="relative flex items-center gap-1 py-2 pointer-events-auto group/bar data-[wide]:gap-2 data-[tight]:gap-0.5"
        style={{ paddingLeft: "calc(0.75rem + var(--app-nav-tab-left, 0px))", paddingRight: "calc(0.75rem + var(--app-nav-tab-right, 0px))" }}
      >
        <div ref={pickerWrapRef} className="min-w-[3.625rem] group-data-[tight]/bar:min-w-[3.125rem]">
          <button
            ref={modelPickerTriggerRef}
            type="button"
            onClick={() => setModelPickerOpen(!modelPickerOpen)}
            title="Change avatar model"
            className="flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-white/12 bg-slate-900/70 pl-1 pr-2.5 text-body text-slate-200 backdrop-blur-md hover:bg-slate-900/90 group-data-[tight]/bar:gap-1 group-data-[tight]/bar:pr-1"
          >
            <span className="relative shrink-0">
              <AvatarThumb path={currentModelPath} className="h-6 w-6 rounded-full" />
              {pinned && (
                <span role="img" aria-label="Pinned" className="absolute -bottom-1 -right-1 rounded-full border border-cyan-300/60 bg-cyan-950 p-0.5 text-cyan-100">
                  <Pin aria-hidden className="h-2.5 w-2.5" />
                </span>
              )}
            </span>
            <span className="truncate max-w-[7rem] group-data-[wide]/bar:max-w-[14rem] group-data-[tight]/bar:hidden">
              {botLabel}
              {currentModel ? <span className="hidden text-white/40 group-data-[wide]/bar:inline"> · {currentModel.name}</span> : null}
            </span>
            <ChevronDown className="h-3 w-3 shrink-0 text-white/40" />
          </button>
          {modelPickerOpen && (
            <ModelPickerDropdown key={speakBot}
              avatar={avatar}
              bots={bots}
              botSlug={speakBot}
              botName={botLabel}
              models={models}
              currentPath={currentModelPath}
              onModelSwitch={path => { setModelPickerOpen(true); onModelSwitch(path); }}
              onClose={() => setModelPickerOpen(false)}
              onModelRenamed={onModelRenamed}
              triggerRef={modelPickerTriggerRef}
            />
          )}
        </div>
        <span className="hidden group-data-[wide]/bar:contents">{framing}</span>
        <div className="flex-1" />
        <span className="contents group-data-[wide]/bar:hidden">{framing}</span>
        {!folded.has("moreRoom") && <MoreRoomButton />}
        {speakBot && !folded.has("speak") && <AvatarSpeakButton bot={speakBot} />}
        {onToggleConversation && !folded.has("conversation") && <button
          type="button"
          onClick={onToggleConversation}
          aria-pressed={conversationOpen}
          aria-label="Conversation"
          title="Conversation"
          className={`${ICON_BTN} ${conversationOpen ? "border-cyan-300/50 bg-slate-900/70 text-cyan-200" : "border-white/10 bg-slate-900/55 text-white/75 hover:text-white"}`}
        >
          <ScrollText className="h-4 w-4" />
        </button>}
        {speakBot && !folded.has("openChat") && <a
          href={`/chat/${encodeURIComponent(speakBot)}`}
          target="_blank"
          rel="noopener"
          aria-label="Open chat in a new tab"
          title="Open chat in a new tab"
          className={`${ICON_BTN} border-white/10 bg-slate-900/55 text-white/75 hover:text-white`}
        >
          <ExternalLink className="h-4 w-4" />
        </a>}
        {currentModelPath && <FeedbackButton modelPath={currentModelPath} open={feedbackOpen} setOpen={setFeedbackOpen} folded={folded.has("feedback")} />}
        {onToggleClipBar && !folded.has("clipBar") && <button
          type="button"
          onClick={onToggleClipBar}
          aria-pressed={clipBarOn}
          aria-label="Clip bar"
          title={clipBarOn ? "Hide the clip bar" : "Show the clip bar"}
          className={`${ICON_BTN} ${clipBarOn ? "border-cyan-300/50 bg-slate-900/70 text-cyan-200" : "border-white/10 bg-slate-900/55 text-white/75 hover:text-white"}`}
        >
          <Clapperboard className="h-4 w-4" />
        </button>}
        {(anyFolded || !!currentModelPath) && (
          <div ref={overflowRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setOverflowOpen((o) => !o)}
              aria-expanded={overflowOpen}
              aria-haspopup="menu"
              aria-label="More"
              title="More"
              className={`${ICON_BTN} ${overflowOpen ? "border-cyan-300/50 bg-slate-900/70 text-cyan-200" : "border-white/10 bg-slate-900/55 text-white/75 hover:text-white"}`}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {overflowOpen && (
              <div role="menu" aria-label="More" data-avatar-toolbar-overflow=""
                className="absolute right-0 top-full z-50 mt-1 w-56 max-w-[calc(100vw-1rem)] rounded-xl border border-white/10 bg-slate-950/95 p-1 shadow-xl backdrop-blur-md">
                {currentModelPath && (
                  <MenuRow onClick={closeAnd(saveMotionRecordingFromUi)} title={`Save every joint's motion for the last 10 s as feedback for bots (${SAVE_MOTION_HOTKEY})`} icon={<Activity className="h-4 w-4" />}>Save last 10 s</MenuRow>
                )}
                {speakBot && folded.has("speak") && <AvatarSpeakButton bot={speakBot} asMenuItem />}
                {onToggleConversation && folded.has("conversation") && (
                  <MenuRow role="menuitemcheckbox" checked={conversationOpen} onClick={closeAnd(onToggleConversation)} icon={<ScrollText className="h-4 w-4" />}>Conversation</MenuRow>
                )}
                {currentModelPath && folded.has("feedback") && (
                  <MenuRow checked={feedbackOpen} onClick={closeAnd(() => setFeedbackOpen(() => true))} icon={<MessageSquareText className="h-4 w-4" />}>Feedback</MenuRow>
                )}
                {onToggleClipBar && folded.has("clipBar") && (
                  <MenuRow role="menuitemcheckbox" checked={clipBarOn} onClick={onToggleClipBar} icon={<Clapperboard className="h-4 w-4" />}>Clip bar</MenuRow>
                )}
                {folded.has("moreRoom") && <MoreRoomButton asMenuItem />}
                {onTogglePose && folded.has("pose") && (
                  <MenuRow role="menuitemcheckbox" checked={posing} onClick={closeAnd(onTogglePose)} icon={<Bone className="h-4 w-4" />}>Pose</MenuRow>
                )}
                {speakBot && folded.has("openChat") && (
                  <MenuRow href={`/chat/${encodeURIComponent(speakBot)}`} icon={<ExternalLink className="h-4 w-4" />}>Open chat in a new tab</MenuRow>
                )}
              </div>
            )}
          </div>
        )}
        {onTogglePose && !folded.has("pose") && <button
          type="button"
          onClick={onTogglePose}
          aria-pressed={posing}
          aria-label="Pose"
          title={posing ? "Leave pose mode (Esc)" : "Pose mode: drag her joints and build animations"}
          className={`inline-flex h-8 w-9 shrink-0 items-center justify-center gap-1.5 rounded-[10px] border text-caption group-data-[wide]/bar:w-auto group-data-[wide]/bar:px-2.5 backdrop-blur-md transition-colors ${posing ? "border-cyan-300/50 bg-cyan-300/15 text-cyan-100" : "border-white/10 bg-slate-900/55 text-white/75 hover:text-white"}`}
        >
          <Bone className="h-4 w-4" />
          <span className="hidden group-data-[wide]/bar:inline">Pose</span>
        </button>}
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
