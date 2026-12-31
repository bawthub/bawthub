"use client";

import { useState, type ReactNode } from "react";
import { Blend, Loader2 } from "lucide-react";
import { Link } from "react-router-dom";
import type { AddableVoice } from "@/app/voiceCatalog/addableVoices";
import { referenceSource } from "@/app/voiceCatalog/moshiVoiceLibrary";
import { PocketConsent } from "@/app/voiceCatalog/PocketConsent";
import { providerLabel } from "@/lib/ttsProviders";
import VoiceRow, { voiceIconButton, type ManagedVoice, type VoicePanel } from "./VoiceRow";

export type AddMode = "add" | "use";

/** What an added row can do to its saved voice. */
export type ManageVoice = {
  /** Why it can't be deleted; null when it can. */
  deleteBlocked: string | null;
  /** A saved mix's page in the voice mixer. */
  mixHref?: string;
  /** Before following `mixHref`: the chat menu closes itself. */
  onLeave?: () => void;
  managed: ManagedVoice;
  favorite: { on: boolean; onToggle: () => void };
  /** The voice's other settings, opened under the row. */
  details?: () => ReactNode;
  /** Something wrong with the saved voice itself, shown without opening anything. */
  problem?: string | null;
};

/**
 * First Add/Add & use tap on a row. Any tap engages the row (the sheet stops
 * Scan) before anything else, including a Pocket clone's consent step, so
 * Scan never keeps advancing while consent is open.
 */
export function startAdd(mode: AddMode, { isClone, consenting, engage, openConsent, add }: {
  isClone: boolean;
  consenting: boolean;
  engage: () => void;
  openConsent: () => void;
  add: (mode: AddMode) => void;
}) {
  engage();
  if (isClone && !consenting) { openConsent(); return; }
  add(mode);
}

/**
 * One addable voice: hear it (rendered by its own provider), then Add or
 * Add & use. A Pocket clone asks for consent inline before either.
 */
export default function AddVoiceRow({ row, unavailable, selected, playing, loading, auditionError, busy, onPlay, onEngage, onAdd, onUse, manage, panel, onPanel }: {
  row: AddableVoice;
  /** Why this voice can't play right now; its source is off. */
  unavailable?: string;
  /** The Scan cursor / last-heard row. */
  selected: boolean;
  playing: boolean;
  loading: boolean;
  auditionError: string | null;
  busy: boolean;
  onPlay: () => void;
  /** First Add/Add & use tap, before consent or adding: the sheet stops Scan. */
  onEngage: () => void;
  onAdd: (mode: AddMode) => void;
  /** Already added: switch this bot to it. Absent: no bot to switch (Add only). */
  onUse?: () => void;
  /** Star, Rename, Delete, Edit mix and details; set on saved rows. */
  manage?: ManageVoice;
  panel: VoicePanel;
  onPanel: (panel: VoicePanel) => void;
}) {
  const [consenting, setConsenting] = useState(false);
  const [consent, setConsent] = useState(false);
  const isClone = row.provider === "pocket";
  const start = (mode: AddMode) => startAdd(mode, {
    // A hidden clone was allowed when it was saved; showing it again copies nothing.
    isClone: isClone && !row.hidden, consenting, engage: onEngage, openConsent: () => setConsenting(true), add: onAdd,
  });
  // TASK-3017: actions keep one line; the name column gives way (truncates) first.
  const button = "min-h-8 pointer-coarse:min-h-11 shrink-0 whitespace-nowrap rounded-md border px-2 text-caption transition-colors disabled:opacity-40";

  const own = row.added || row.hidden ? manage : undefined;
  const actions = row.added ? onUse && !unavailable && (
    <button type="button" disabled={busy} onClick={onUse}
      className={`${button} ml-1 border-emerald-300/30 text-emerald-200 hover:bg-emerald-500/15`}>
      Use
    </button>
  ) : !consenting && (
    <span className="ml-1 flex gap-1.5">
      <button type="button" disabled={busy} onClick={() => start("add")}
        className={`${button} border-white/15 text-white/75 hover:bg-white/10`}>
        {busy && !onUse ? <Loader2 className="h-3 w-3 animate-spin" /> : "Add"}
      </button>
      {onUse && !(row.hidden && unavailable) && (
        <button type="button" disabled={busy} onClick={() => start("use")}
          className={`${button} border-cyan-300/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20`}>
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Add & use"}
        </button>
      )}
    </span>
  );

  return (
    <VoiceRow compact data-voice-key={row.key} name={row.label} hint={row.key} provider={row.provider} selected={selected}
      panel={panel} onPanel={(next) => { if (next) onEngage(); onPanel(next); }}
      subline={<>{row.added && <span className="text-emerald-200/80">Added · </span>}{row.hidden && <span className="text-white/80">Hidden · </span>}{unavailable ? <span className="text-amber-200/85">{unavailable}</span> : <>{isClone ? "Pocket clone" : providerLabel(row.provider)}{row.detail ? ` · ${row.detail}` : ""}</>}</>}
      play={{ state: loading ? "loading" : playing ? "playing" : "idle", onToggle: onPlay, available: !unavailable, error: auditionError }}
      favorite={own?.favorite}
      extra={own?.mixHref && (
        <Link to={own.mixHref} onClick={own.onLeave} title="Edit mix" aria-label={`Edit mix ${row.label}`}
          className={`${voiceIconButton(true)} text-white/70 hover:text-cyan-200`}>
          <Blend aria-hidden="true" className="h-4 w-4" />
        </Link>
      )}
      managed={own?.managed} deleteBlocked={own?.deleteBlocked} details={own?.details} trailing={actions}>
      {own?.problem && <p role="status" className="px-2 pb-1.5 text-caption text-amber-200">{own.problem}</p>}
      {consenting && !row.added && isClone && "entry" in row && (
        <div className="space-y-1.5 px-2.5 pb-2">
          <PocketConsent checked={consent} onChange={setConsent} source={referenceSource(row.entry)} />
          <div className="flex flex-wrap gap-1.5">
            <button type="button" disabled={!consent || busy} onClick={() => onAdd("add")}
              className={`${button} border-white/15 text-white/75 hover:bg-white/10`}>Add clone</button>
            {onUse && (
              <button type="button" disabled={!consent || busy} onClick={() => onAdd("use")}
                className={`${button} border-violet-300/35 bg-violet-500/10 text-violet-100 hover:bg-violet-500/20`}>
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Add clone & use"}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => { setConsenting(false); setConsent(false); }}
              className={`${button} border-transparent text-white/50 hover:text-white/80`}>Cancel</button>
          </div>
        </div>
      )}
    </VoiceRow>
  );
}
