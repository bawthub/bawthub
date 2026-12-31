"use client";

/**
 * TASK-3829: the one voice row. Every voice list (chat, call, mixer, Voices
 * page, provider settings, Setup) renders this, so Play, Favorite, Rename and
 * Delete look and work the same everywhere. A list leaves out what a voice
 * can't do there; picking the voice stays separate from the actions.
 */
import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { Check, ChevronDown, Gauge, Loader2, Pencil, Play, Square, Star, Trash2 } from "lucide-react";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { defaultSpeedLabel } from "@/lib/ui/SpeedRange";
import { useDefaultSpeed } from "@/app/(app)/(dashboard)/tools/tts/defaultSpeed";
import type { VoicePreview, VoicePreviewState } from "@/app/voiceCatalog/VoicePreviewButton";
import { DeleteVoicePanel, RenameVoiceForm, VoiceSpeedPanel } from "./VoiceRowForms";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";
/** Compact on a mouse, a full touch target on a finger. */
const COMPACT = "min-h-8 min-w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11";
const TOUCH = "min-h-11 min-w-11";

/** An icon button in a row; lists use it for their own extras (Edit mix, Tune). */
export const voiceIconButton = (compact = false) =>
  `flex shrink-0 items-center justify-center rounded-lg disabled:opacity-40 ${FOCUS} ${compact ? COMPACT : TOUCH}`;

export type VoicePanel = "rename" | "delete" | "speed" | "details" | null;
export type VoicePlay = { state: VoicePreviewState; onToggle: () => void; available?: boolean; error?: string | null };

/** A picker's shared preview as one row's Play. */
export const previewPlay = (preview: VoicePreview, voiceId: string): VoicePlay => ({
  state: preview.stateOf(voiceId), onToggle: () => preview.toggle(voiceId),
  available: preview.available, error: preview.errorOf(voiceId),
});

/** One open Rename or Delete per list: spread `of(key)` on each row. */
export function useVoicePanels() {
  const [open, setOpen] = useState<{ key: string; panel: VoicePanel } | null>(null);
  return {
    of: (key: string) => ({
      panel: open?.key === key ? open.panel : null,
      onPanel: (panel: VoicePanel) => setOpen(panel ? { key, panel } : null),
    }),
    close: () => setOpen(null),
  };
}

/** Rename and Delete come with the saved voice they act on: the one the row had when the panel opened. */
export interface ManagedVoice {
  savedId: string;
  onRename: (name: string, savedId: string) => Promise<void>;
  onDelete: (savedId: string) => Promise<void>;
  /** The voice's own playback speed, on engines that have it; none follows the site's. */
  speed?: number | null;
  onSpeed?: (speed: number | null, savedId: string) => Promise<void>;
}

interface VoiceRowProps extends Omit<HTMLAttributes<HTMLElement>, "onSelect"> {
  as?: "li" | "div";
  name: string;
  /** The voice's name in button labels, where two rows share a visible name. */
  spokenName?: string;
  /** Second line: "Female · Default". */
  subline?: ReactNode;
  /** More about the voice, inside the pick area (a mix's shares). */
  detail?: ReactNode;
  /** The pick area's tooltip. */
  hint?: string;
  selected?: boolean;
  /** Picks the voice. Omitted: the name is plain text. */
  onSelect?: () => void;
  leading?: ReactNode;
  play?: VoicePlay;
  favorite?: { on: boolean; onToggle: () => void };
  /** List-specific icon buttons, before Rename and Delete. */
  extra?: ReactNode;
  /** Omitted: the voice isn't saved, so there is nothing to rename or delete. */
  managed?: ManagedVoice;
  /** Why Delete can't go ahead, shown when it's tapped; null when it can. */
  deleteBlocked?: string | null;
  provider?: string;
  /** Everything else about a saved voice, opened under the row (the Voices page). */
  details?: () => ReactNode;
  /** Text buttons after the icons (Use, Make default). */
  trailing?: ReactNode;
  compact?: boolean;
  panel?: VoicePanel;
  onPanel?: (panel: VoicePanel) => void;
  children?: ReactNode;
}

export default function VoiceRow({
  as: Tag = "li", name, spokenName = name, subline, detail, hint, selected = false, onSelect, leading, play, favorite, extra, managed,
  deleteBlocked = null, provider = "", details, trailing, compact = false, panel = null, onPanel = () => {}, children, className = "", ...rest
}: VoiceRowProps) {
  const root = useRef<HTMLElement | null>(null);
  useOverlayEscape(!!panel, () => onPanel(null), { within: root });
  // Closing a panel gives focus back to the button that opened it, unless
  // focus already moved on (another row's panel opened).
  const last = useRef(panel);
  useEffect(() => {
    const closed = last.current;
    last.current = panel;
    // Opened low in a scrolling list, the panel's buttons would sit below the fold.
    if (panel) root.current?.scrollIntoView?.({ block: "nearest" });
    const doc = root.current?.ownerDocument;
    if (!closed || panel || !doc) return;
    if (doc.activeElement && doc.activeElement !== doc.body && !root.current!.contains(doc.activeElement)) return;
    root.current!.querySelector<HTMLElement>(`[data-voice-action="${closed}"]`)?.focus({ preventScroll: true });
  }, [panel]);

  // A speed save outlives its panel: Close or another panel must not hide that it failed.
  const [savingSpeed, setSavingSpeed] = useState<{ speed: number | null } | null>(null);
  const [speedError, setSpeedError] = useState<string | null>(null);
  const saveSpeed = async (speed: number | null, savedId: string) => {
    setSavingSpeed({ speed });
    setSpeedError(null);
    try {
      await managed?.onSpeed?.(speed, savedId);
    } catch (err) {
      setSpeedError(err instanceof Error ? err.message : "the voice service didn't answer");
    } finally {
      setSavingSpeed(null);
    }
  };

  const site = useDefaultSpeed();
  const ownSpeed = managed?.speed ?? null;
  const icon = voiceIconButton(compact);
  const playing = !!play && play.state !== "idle";
  const text = (
    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
      <span className="block text-label leading-tight">{name}</span>
      {subline && <span className="mt-0.5 block text-caption text-white/65">{subline}</span>}
      {detail}
    </span>
  );
  // The name keeps a readable width; when the actions don't fit beside it they wrap below.
  const nameArea = `flex min-w-[min(100%,6.5rem)] flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left ${compact ? "min-h-8" : "min-h-11"}`;
  return (
    <Tag {...rest} ref={(el: HTMLElement | null) => { root.current = el; }} aria-current={selected || undefined}
      className={`rounded-lg border ${selected ? "border-cyan-300/40 bg-cyan-500/15" : panel ? "border-white/25 bg-white/[0.03]" : "border-white/[0.06] bg-white/[0.01] hover:bg-white/5"} ${className}`}>
      {panel === "rename" && managed ? (
        <RenameVoiceForm name={name} savedId={managed.savedId} onSave={managed.onRename} onClose={() => onPanel(null)} />
      ) : (
        <div className="flex flex-wrap items-center gap-x-0.5 px-0.5 py-0.5">
          {leading}
          {onSelect ? (
            <button type="button" onClick={onSelect} title={hint} aria-pressed={selected}
              className={`${nameArea} ${FOCUS} ${selected ? "text-cyan-100" : "text-white/85"}`}>
              {selected && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-cyan-300" />}
              {text}
            </button>
          ) : <div title={hint} className={`${nameArea} text-white/85`}>{text}</div>}
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end">
            {play && (
              <button type="button" onClick={play.onToggle} disabled={play.available === false}
                aria-label={`${playing ? "Stop" : "Play"} ${spokenName}`} title={playing ? "Stop" : "Play"}
                className={`${icon} ${play.error ? "text-rose-300" : playing ? "bg-cyan-400/10 text-cyan-300" : "text-white/75 hover:text-cyan-200"}`}>
                {play.state === "loading" ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                  : playing ? <Square aria-hidden="true" className="h-3.5 w-3.5 fill-current" />
                    : <Play aria-hidden="true" className="h-4 w-4" />}
              </button>
            )}
            {favorite && (
              <button type="button" onClick={favorite.onToggle} aria-pressed={favorite.on}
                aria-label={`${favorite.on ? "Unstar" : "Star"} ${spokenName}`} title={favorite.on ? "Unstar" : "Star"}
                className={`${icon} hover:text-amber-200 ${favorite.on ? "text-amber-300" : "text-white/60"}`}>
                <Star aria-hidden="true" className="h-4 w-4" fill={favorite.on ? "currentColor" : "none"} />
              </button>
            )}
            {extra}
            {managed?.onSpeed && (
              <button type="button" data-voice-action="speed" aria-expanded={panel === "speed"}
                onClick={() => onPanel(panel === "speed" ? null : "speed")}
                aria-label={`Speed of ${spokenName}, ${ownSpeed === null ? defaultSpeedLabel(site) : `${ownSpeed}×`}`} title="Speed"
                className={`${icon} ${compact ? "gap-1" : "flex-col"} ${ownSpeed === null ? "text-white/70" : `text-cyan-200 ${compact ? "px-1.5" : ""}`} hover:text-cyan-200`}>
                <Gauge aria-hidden="true" className="h-4 w-4" />
                {ownSpeed !== null && <span aria-hidden="true" className="text-caption leading-none tabular-nums">{ownSpeed}×</span>}
              </button>
            )}
            {managed && (
              <button type="button" data-voice-action="rename" onClick={() => onPanel("rename")}
                aria-label={`Rename ${spokenName}`} title="Rename" className={`${icon} text-white/70 hover:text-cyan-200`}>
                <Pencil aria-hidden="true" className="h-4 w-4" />
              </button>
            )}
            {managed && (
              <button type="button" data-voice-action="delete" aria-expanded={panel === "delete"}
                onClick={() => onPanel(panel === "delete" ? null : "delete")}
                aria-label={`Delete ${spokenName}`} title="Delete" className={`${icon} text-rose-300/80 hover:text-rose-200`}>
                <Trash2 aria-hidden="true" className="h-4 w-4" />
              </button>
            )}
            {details && (
              <button type="button" data-voice-action="details" aria-expanded={panel === "details"}
                onClick={() => onPanel(panel === "details" ? null : "details")}
                aria-label={`Voice details of ${spokenName}`} title="Voice details" className={`${icon} text-white/70 hover:text-cyan-200`}>
                <ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform motion-reduce:transition-none ${panel === "details" ? "rotate-180" : ""}`} />
              </button>
            )}
            {trailing}
          </div>
        </div>
      )}
      {play?.error && <p role="alert" className="px-2 pb-1.5 text-caption text-rose-200">Couldn&apos;t play: {play.error}</p>}
      {speedError && <p role="alert" className="px-2 pb-1.5 text-caption text-rose-200">Couldn&apos;t change the speed: {speedError}</p>}
      {panel === "speed" && managed?.onSpeed && (
        <VoiceSpeedPanel name={name} savedId={managed.savedId} speed={ownSpeed} pending={savingSpeed} onPick={(speed, id) => void saveSpeed(speed, id)} onClose={() => onPanel(null)} />
      )}
      {panel === "delete" && managed && (
        <DeleteVoicePanel name={name} savedId={managed.savedId} provider={provider} blocked={deleteBlocked} onDelete={managed.onDelete} onClose={() => onPanel(null)} />
      )}
      {children}
      {panel === "details" && details && (
        <div role="group" aria-label={`Details of ${name}`} className="space-y-3 border-t border-white/10 px-2.5 py-2.5">{details()}</div>
      )}
    </Tag>
  );
}
