"use client";

import { useEffect, useState } from "react";
import {
  DOWN_REASONS, REASON_LABEL, SLOT_LABEL,
  type ClipVoteInput, type DownReason, type NowPlaying,
} from "@/lib/avatarClipReview";

/**
 * TASK-3589: which animation clip is playing, with thumbs up/down. Shows with
 * the viewer's hover controls; the pin keeps it on screen. A thumbs down asks
 * why, and lets the operator switch to the clip before, since a click lands a
 * second or two after the motion that prompted it.
 */
const PIN_KEY = "bawthub.avatar.clipLabelPinned";

export interface ClipReviewBarProps {
  current: NowPlaying | null;
  previous: NowPlaying | null;
  /** Top offset in px (the desktop overlay has a title bar). */
  top?: number | string;
  /** "fixed" in the desktop overlay; "absolute" inside the viewer page. */
  position?: "fixed" | "absolute";
  onVote: (vote: Omit<ClipVoteInput, "modelPath" | "spokenText" | "botSlug">) => Promise<string | null>;
}

function speedText(speed: number) {
  return `${speed.toFixed(Number.isInteger(Math.round(speed * 100) / 10) ? 1 : 2)}×`;
}

export function clipLine(np: NowPlaying): string {
  return `${np.label} · ${SLOT_LABEL[np.slot]} · ${speedText(np.speed)}`;
}

export default function ClipReviewBar({
  current, previous, position = "absolute", onVote,
  // Below the app top bar and the viewer's own button row.
  top = "calc(var(--app-nav-cover, var(--app-nav-height, 56px)) + var(--event-row-offset, 0px) + var(--ops-strip-offset, 0px) + 56px)",
}: ClipReviewBarProps) {
  const [pinned, setPinned] = useState(() => {
    try { return localStorage.getItem(PIN_KEY) === "1"; } catch { return false; }
  });
  const [asking, setAsking] = useState<{ target: NowPlaying; other: NowPlaying | null } | null>(null);
  const [reasons, setReasons] = useState<DownReason[]>([]);
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try { localStorage.setItem(PIN_KEY, pinned ? "1" : "0"); } catch { /* private mode */ }
  }, [pinned]);
  useEffect(() => {
    if (!status) return undefined;
    const t = setTimeout(() => setStatus(null), 2500); // UI: fade the confirmation
    return () => clearTimeout(t);
  }, [status]);

  const send = async (target: NowPlaying, verdict: "up" | "down") => {
    setBusy(true);
    const error = await onVote({
      clipId: target.clipId, clipLabel: target.label, slot: target.slot, speed: target.speed,
      verdict, reasons: verdict === "down" ? reasons : [], ...(note.trim() ? { note: note.trim() } : {}),
      ...(target.decisionId ? { decisionId: target.decisionId } : {}),
    });
    setBusy(false);
    if (error) { setStatus(error); return; }
    setAsking(null); setReasons([]); setNote("");
    setStatus(verdict === "up" ? `Liked ${target.label}` : `Noted: ${target.label}`);
  };

  const shown = pinned || asking != null;
  const chip = (on: boolean) => ({
    padding: "3px 8px", borderRadius: 999, cursor: "pointer",
    border: `1px solid ${on ? "rgba(138,124,255,.9)" : "rgba(255,255,255,.2)"}`,
    background: on ? "rgba(138,124,255,.35)" : "transparent", color: "inherit",
  }) as const;
  const icon = { width: 28, height: 24, border: 0, borderRadius: 6, background: "transparent", color: "inherit", cursor: "pointer" } as const;

  return (
    <div
      data-clip-review=""
      data-shown={shown ? "" : undefined}
      className="text-caption"
      style={{
        position, top, left: position === "absolute" ? "calc(8px + var(--app-nav-tab-left, 0px))" : 8, zIndex: 49, maxWidth: "min(360px, calc(100vw - 16px))",
        color: "#dfe3ff", display: "flex", flexDirection: "column", gap: 6,
      }}
    >
      <style>{"[data-clip-review]{opacity:0;pointer-events:none;transition:opacity .15s}html[data-desktop-hover] [data-clip-review],[data-avatar-root]:hover [data-clip-review],[data-clip-review][data-shown]{opacity:1;pointer-events:auto}@media (hover:none){[data-clip-review]{opacity:1;pointer-events:auto}}"}</style>
      <div style={{ display: "flex", alignItems: "center", gap: 2, padding: "0 2px 0 10px", minHeight: 30, borderRadius: 8, background: "rgba(16,20,48,.85)", border: "1px solid rgba(138,124,255,.35)" }}>
        <span title={current?.why} style={{ flex: 1, minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>
          {status ?? (current ? clipLine(current) : "No clip playing")}
        </span>
        <button type="button" style={icon} title="Good animation" aria-label="Thumbs up" disabled={!current || busy}
          onClick={() => current && void send(current, "up")}>👍</button>
        <button type="button" style={icon} title="Bad animation: say why" aria-label="Thumbs down" disabled={!current || busy}
          onClick={() => current && setAsking({ target: current, other: previous })}>👎</button>
        <button type="button" style={{ ...icon, opacity: pinned ? 1 : 0.5 }} title={pinned ? "Unpin label" : "Keep label on screen"}
          aria-label="Pin clip label" aria-pressed={pinned} onClick={() => setPinned((p) => !p)}>📌</button>
      </div>
      {asking && (
        <div role="dialog" aria-label="What was wrong" style={{ padding: 10, borderRadius: 8, background: "rgba(16,20,48,.97)", border: "1px solid rgba(138,124,255,.4)", display: "flex", flexDirection: "column", gap: 8 }}>
          <div>
            What was wrong with <strong>{asking.target.label}</strong> ({SLOT_LABEL[asking.target.slot]}, {speedText(asking.target.speed)})?
          </div>
          {asking.other && asking.other.clipId !== asking.target.clipId && (
            <button type="button" style={{ ...chip(false), alignSelf: "flex-start" }}
              onClick={() => setAsking({ target: asking.other!, other: asking.target })}>
              Meant the one before: {asking.other.label}
            </button>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {DOWN_REASONS.map((r) => {
              const on = reasons.includes(r);
              return (
                <button key={r} type="button" style={chip(on)} aria-pressed={on}
                  onClick={() => setReasons((rs) => (on ? rs.filter((x) => x !== r) : [...rs, r]))}>
                  {REASON_LABEL[r]}
                </button>
              );
            })}
          </div>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000}
            placeholder="Anything else (optional)"
            style={{ width: "100%", resize: "vertical", borderRadius: 6, padding: 6, background: "rgba(0,0,0,.3)", color: "inherit", border: "1px solid rgba(255,255,255,.2)" }} />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
            <button type="button" style={chip(false)} onClick={() => { setAsking(null); setReasons([]); setNote(""); }}>Cancel</button>
            <button type="button" style={chip(true)} disabled={busy || (!reasons.length && !note.trim())}
              onClick={() => void send(asking.target, "down")}>Send</button>
          </div>
        </div>
      )}
    </div>
  );
}
