"use client";

import { useState } from "react";
import { Loader2, Play, Square } from "lucide-react";
import type { AddableVoice } from "@/lib/voiceCatalog/addableVoices";
import { referenceSource } from "@/lib/voiceCatalog/moshiVoiceLibrary";
import { PocketConsent } from "@/lib/voiceCatalog/PocketConsent";
import { providerLabel } from "@/lib/ttsProviders";

export type AddMode = "add" | "use";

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
export default function AddVoiceRow({ row, selected, playing, loading, auditionError, busy, onPlay, onEngage, onAdd, onUse }: {
  row: AddableVoice;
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
}) {
  const [consenting, setConsenting] = useState(false);
  const [consent, setConsent] = useState(false);
  const isClone = row.provider === "pocket";
  const start = (mode: AddMode) => startAdd(mode, {
    isClone, consenting, engage: onEngage, openConsent: () => setConsenting(true), add: onAdd,
  });
  // TASK-3017: actions keep one line; the name column gives way (truncates) first.
  const button = "min-h-8 shrink-0 whitespace-nowrap rounded-md border px-2 text-caption transition-colors disabled:opacity-40";

  return (
    <li
      data-voice-key={row.key}
      aria-current={selected || undefined}
      className={`rounded-lg border px-2 py-1.5 ${selected ? "border-cyan-300/40 bg-cyan-500/10" : "border-transparent hover:bg-white/5"}`}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onPlay}
          aria-label={playing ? `Stop ${row.label}` : `Hear ${row.label}`}
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ${
            playing ? "border-cyan-300/40 bg-cyan-500/20 text-cyan-100" : "border-white/15 text-white/70 hover:bg-white/10"
          }`}
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : playing ? <Square className="h-3 w-3" /> : <Play className="h-3.5 w-3.5" />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-label text-white/90" title={row.key}>{row.label}</div>
          <div className="truncate text-caption text-white/45">
            {isClone ? "Pocket clone" : providerLabel(row.provider)}{row.detail ? ` · ${row.detail}` : ""}
          </div>
        </div>
        {row.added ? (
          onUse ? (
            <button type="button" disabled={busy} onClick={onUse}
              className={`${button} border-emerald-300/30 text-emerald-200 hover:bg-emerald-500/15`}>
              Added · Use
            </button>
          ) : <span className="text-caption text-emerald-200/80">Added</span>
        ) : !consenting && (
          <>
            <button type="button" disabled={busy} onClick={() => start("add")}
              className={`${button} border-white/15 text-white/75 hover:bg-white/10`}>
              {busy && !onUse ? <Loader2 className="h-3 w-3 animate-spin" /> : "Add"}
            </button>
            {onUse && (
              <button type="button" disabled={busy} onClick={() => start("use")}
                className={`${button} border-cyan-300/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20`}>
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Add & use"}
              </button>
            )}
          </>
        )}
      </div>
      {auditionError && <p role="alert" className="mt-1 pl-10 text-caption text-rose-200">{auditionError}</p>}
      {consenting && !row.added && isClone && (
        <div className="mt-1.5 space-y-1.5 pl-10">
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
    </li>
  );
}
