"use client";

import { clipVoteImageUrl } from "./clipShot";
import { useEffect, useState } from "react";
import {
  AVATAR_CLIP_TUNING_CHANGED_WINDOW_EVENT, parseClipTuningChanged, REASON_LABEL, SLOT_LABEL,
  isDownReason, isClipSlot,
} from "@/lib/avatarClipReview";
import type { ClipTuningRow } from "@/lib/avatarClipTuning";

/**
 * TASK-3589: review of clip votes for one model (avatar settings,
 * Animations → Votes). Clips a vote changed come first, each with an undo
 * that clears its vetoes and resets its speed; the vote history follows.
 * Loads when opened; vote effects from any window arrive on the app stream.
 */
interface VoteRow {
  id: string;
  clipId: string;
  clipLabel: string;
  slot: string;
  speed: number;
  verdict: "up" | "down";
  reasons: string[];
  note?: string | null;
  imageAssetId?: string | null;
  botSlug?: string | null;
  createdAt: string;
}

function speedText(s: number) {
  return `${Math.round(s * 100) / 100}×`;
}

export default function ClipVotesReview({ modelPath, mine = false, onPick }: {
  modelPath: string;
  /** TASK-3639: only the viewer's own votes (the toolbar's Feedback history), without the undo list. */
  mine?: boolean;
  /** Loop on an idle clip's vote; the caller says whether the viewer could loop it. */
  onPick?: (clipId: string) => void;
}) {
  const [votes, setVotes] = useState<VoteRow[] | null>(null);
  const [tuning, setTuning] = useState<ClipTuningRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    const q = encodeURIComponent(modelPath);
    Promise.all([
      fetch(`/api/avatar/clip-votes?${mine ? "mine=1&" : ""}modelPath=${q}`, { signal: ctl.signal, credentials: "same-origin" }).then((r) => r.json()),
      fetch(`/api/avatar/clip-tuning?model=${q}`, { signal: ctl.signal, credentials: "same-origin" }).then((r) => r.json()),
    ]).then(([v, t]) => {
      setVotes((v as { votes?: VoteRow[] }).votes ?? []);
      setTuning((t as { rows?: ClipTuningRow[] }).rows ?? []);
      setError(null);
    }).catch((e: unknown) => { if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : "Couldn't load votes"); });
    const onChange = (e: Event) => {
      const c = parseClipTuningChanged((e as CustomEvent).detail);
      if (!c || c.modelPath !== modelPath) return;
      setTuning((rows) => [...rows.filter((r) => r.clipId !== c.clipId), c]);
    };
    window.addEventListener(AVATAR_CLIP_TUNING_CHANGED_WINDOW_EVENT, onChange);
    return () => { ctl.abort(); window.removeEventListener(AVATAR_CLIP_TUNING_CHANGED_WINDOW_EVENT, onChange); };
  }, [modelPath, mine]);

  const undo = async (clipId: string) => {
    const res = await fetch("/api/avatar/clip-tuning", {
      method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelPath, clipId, vetoedSlots: [], speed: 1 }),
    }).catch(() => null);
    if (!res?.ok) { setError("Undo failed"); return; }
    setTuning((rows) => rows.map((r) => (r.clipId === clipId ? { ...r, vetoedSlots: [], speed: 1 } : r)));
  };

  const labelOf = (clipId: string) => votes?.find((v) => v.clipId === clipId)?.clipLabel ?? clipId;
  const changed = tuning.filter((r) => r.vetoedSlots.length > 0 || r.speed !== 1);

  if (error) return <p className="text-caption text-red-300/80 py-2">{error}</p>;
  if (!votes) return <p className="text-caption text-white/30 text-center py-4">Loading votes…</p>;

  return (
    <div className="flex flex-col gap-3" data-clip-votes-review="">
      {!mine && <div className="flex flex-col gap-1">
        <div className="text-caption text-white/50 font-medium">Changed by votes</div>
        {changed.length === 0 && <p className="text-caption text-white/30 py-1">No clip is vetoed or sped up or slowed down.</p>}
        {changed.map((r) => (
          <div key={r.clipId} className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-black/30 border border-white/10 text-caption">
            <div className="flex-1 min-w-0">
              <div className="text-white/80 truncate">{labelOf(r.clipId)}</div>
              <div className="text-white/40">
                {r.vetoedSlots.length > 0 && <>Not in: {r.vetoedSlots.map((s) => SLOT_LABEL[s]).join(", ")}</>}
                {r.vetoedSlots.length > 0 && r.speed !== 1 && " · "}
                {r.speed !== 1 && <>Speed {speedText(r.speed)}</>}
              </div>
            </div>
            <button type="button" onClick={() => void undo(r.clipId)}
              className="px-2 py-1 rounded-md border border-white/15 text-white/60 hover:text-white/90 hover:border-white/40">
              Undo
            </button>
          </div>
        ))}
      </div>}
      <div className="flex flex-col gap-1">
        {!mine && <div className="text-caption text-white/50 font-medium">Votes</div>}
        {votes.length === 0 && <p className="text-caption text-white/30 py-1">No votes yet. Use the thumbs on the clip label over the avatar.</p>}
        {votes.map((v) => (
          <div key={v.id} data-clip-vote-row="" className="px-3 py-1.5 rounded-lg bg-black/30 border border-white/10 text-caption">
            <div className="flex gap-2">
              <span>{v.verdict === "up" ? "👍" : "👎"}</span>
              <span className="flex-1 min-w-0 truncate text-white/80">{v.clipLabel}</span>
              {/* Only idle clips can be looped; talking and gesture clips play on their own. */}
              {onPick && v.slot === "idle" && (
                <button type="button" data-clip-vote-loop="" onClick={() => onPick(v.clipId)}
                  className="px-1.5 rounded border border-white/15 text-white/60 hover:text-white/90 hover:border-white/40">
                  Loop
                </button>
              )}
              <span className="text-white/30 whitespace-nowrap">{new Date(v.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
            </div>
            <div className="text-white/40">
              {isClipSlot(v.slot) ? SLOT_LABEL[v.slot] : v.slot} · {speedText(v.speed)}
              {v.reasons.filter(isDownReason).map((r) => ` · ${REASON_LABEL[r]}`).join("")}
              {v.botSlug ? ` · ${v.botSlug}` : ""}
            </div>
            {v.note && <div className="text-white/60 break-words">{v.note}</div>}
            {v.imageAssetId && (
              <a href={clipVoteImageUrl(v.imageAssetId)!} target="_blank" rel="noreferrer" className="inline-block mt-1" title="Open screenshot">
                <img src={clipVoteImageUrl(v.imageAssetId)!} alt={`Screenshot for ${v.clipLabel}`} className="h-16 max-w-[160px] object-cover rounded border border-white/10" loading="lazy" />
              </a>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
