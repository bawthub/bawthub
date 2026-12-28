"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ALWAYS_SHOWN_QUERY, clipTransportStyles } from "./clipTransport";
import { useTouchDevice } from "../../chat/viewport/useTouchDevice";
import {
  DOWN_REASONS, REASON_LABEL, SLOT_LABEL,
  type ClipVoteInput, type DownReason, type NowPlaying,
} from "@/lib/avatarClipReview";
import { readImageFile } from "@/lib/readImageFile";
import { switchFormat, useDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { readVisibleViewport } from "@/lib/ui/visibleViewport";

/**
 * TASK-3589: which animation clip is playing, with thumbs up/down. Shows with
 * the viewer's hover controls; the pin keeps it on screen. A thumbs down asks
 * why, and lets the operator switch to the clip before, since a click lands a
 * second or two after the motion that prompted it.
 */
const PIN_FORMAT = switchFormat("1", "0", false);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export interface MyClipVote {
  verdict: "up" | "down";
  reasons: DownReason[];
  note: string | null;
  /** Attached screenshot's asset id and its URL. */
  imageAssetId: string | null;
  imageUrl: string | null;
}

export interface BarOffset { x: number; y: number }

/** How much of the page top the app's own bars cover. */
const COVER = "(var(--app-nav-cover, var(--app-nav-height, 56px)) + var(--event-row-offset, 0px) + var(--ops-strip-offset, 0px))";
/** The bar's usual place below them: past the viewer's own button row. */
const BELOW_BARS_PX = 56;

/** Keep a dragged bar above `vh`: its whole width and at least its top row, or all of it below `floor`. */
export function clampOffset(o: BarOffset, natural: { left: number; top: number; width: number; height: number }, vw: number, vh: number, floor?: number): BarOffset {
  const row = floor != null ? natural.height : Math.min(natural.height, 48);
  const x = Math.min(Math.max(o.x, -natural.left), Math.max(-natural.left, vw - natural.width - natural.left));
  const y = Math.max((floor ?? 0) - natural.top, Math.min(o.y, vh - row - natural.top));
  return { x: Math.round(x), y: Math.round(y) };
}

export interface ClipReviewBarProps {
  current: NowPlaying | null;
  previous: NowPlaying | null;
  /** Top offset in px (the desktop overlay has a title bar). */
  top?: number | string;
  /** "fixed" in the desktop overlay; "absolute" inside the viewer page. */
  position?: "fixed" | "absolute";
  /** TASK-3661: where the person dragged the bar, in px from its usual place. */
  offset?: BarOffset | null;
  /** Height in px of the message box at the bottom of the page, which the bar never covers (TASK-4606). */
  boxHeight?: number;
  /** Called once a drag ends (null: back to the usual place). */
  onOffset?: (offset: BarOffset | null) => void;
  /**
   * The bar's main row while it stays on screen in its usual place, else null.
   * Hovering, looping or the feedback form never count, so a view that makes
   * room for the row doesn't move with them (TASK-4212).
   */
  onFixedRow?: (row: HTMLElement | null) => void;
  /**
   * `image` is a newly attached screenshot as a data URL (TASK-3639), which the
   * caller uploads; `imageAssetId` keeps the one already on the vote.
   */
  onVote: (vote: Omit<ClipVoteInput, "modelPath" | "spokenText" | "botSlug"> & { image?: string }) => Promise<string | null>;
  /** This person's earlier vote per clip id (TASK-3639): lit thumb, and the dialog edits it. */
  myVotes?: Record<string, MyClipVote>;
  /** Grab the avatar's current frame as a data URL, or null when there is no canvas. */
  onCapture?: () => string | null;
  /** TASK-3655: open the clip showing now (any slot) in the pose editor as keys. */
  onEdit?: (clip: NowPlaying) => void;
  /** TASK-3662: the clip showing has a saved edit; onRevert plays the original again. */
  edited?: boolean;
  onRevert?: (clip: NowPlaying) => void;
  /** TASK-3642: loop the idle clip showing now, stopping the automatic rotation. */
  onLoop?: () => void;
  /** Loop, Back and Forward loop the selected clip until Play returns to automatic clips. */
  held?: boolean;
  /** The held clip; only it is labelled "Looping" (not talking, or a shared idle while the pack fades back in). */
  heldId?: string | null;
  canBack?: boolean;
  canForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
  onResume?: () => void;
  /** The thumbs-down dialog opened on `target`, or closed (null). */
  onAsking?: (target: NowPlaying | null) => void;
}

function speedText(speed: number) {
  return `${speed.toFixed(Number.isInteger(Math.round(speed * 100) / 10) ? 1 : 2)}×`;
}

export function clipLine(np: NowPlaying): string {
  return `${np.label} · ${SLOT_LABEL[np.slot]} · ${speedText(np.speed)}`;
}

export default function ClipReviewBar({
  current, previous, position = "absolute", onVote,
  held = false, heldId, canBack = false, canForward = false,
  onBack, onForward, onLoop, onResume, onAsking, onCapture, onEdit, edited, onRevert, myVotes = {}, offset, onOffset, boxHeight = 0, onFixedRow,
  top = `calc(${COVER} + ${BELOW_BARS_PX}px)`,
}: ClipReviewBarProps) {
  const [pinned, setPinned] = useDevicePreference(DEVICE_PREF_KEYS.avatarClipLabelPinned, PIN_FORMAT);
  // TASK-3661: drag the bar anywhere; `fit` is the offset drawn, kept inside the window.
  const rootRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<BarOffset | null>(null);
  const want = dragging ?? offset ?? { x: 0, y: 0 };
  const [fit, setFit] = useState<BarOffset>(want);
  const fitRef = useRef(fit);
  const [asking, setAskingState] = useState<{ target: NowPlaying; other: NowPlaying | null } | null>(null);
  const formOpen = asking != null;
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const refit = () => {
      const r = el.getBoundingClientRect();
      if (!r.width) return; // hidden while a message is typed
      const natural = { left: r.left - fitRef.current.x, top: r.top - fitRef.current.y, width: r.width, height: r.height };
      // The form is typed in, so all of it stays between the app's bars and the keyboard.
      const floor = formOpen && position === "absolute" ? natural.top - BELOW_BARS_PX : formOpen || boxHeight ? 0 : undefined;
      const bottom = (readVisibleViewport()?.height ?? window.innerHeight) - (formOpen ? 0 : boxHeight);
      const next = clampOffset({ x: want.x, y: want.y }, natural, window.innerWidth, bottom, floor);
      if (next.x !== fitRef.current.x || next.y !== fitRef.current.y) { fitRef.current = next; setFit(next); }
    };
    refit();
    // UI: keep the bar on screen as the window, the keyboard or the bar itself changes size
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    const vv = window.visualViewport;
    window.addEventListener("resize", refit);
    vv?.addEventListener("resize", refit);
    return () => { ro.disconnect(); window.removeEventListener("resize", refit); vv?.removeEventListener("resize", refit); };
  }, [want.x, want.y, formOpen, position, boxHeight]);
  const rowRef = useRef<HTMLDivElement>(null);
  const alwaysShown = useTouchDevice(ALWAYS_SHOWN_QUERY) || pinned;
  const fixed = alwaysShown && !offset?.x && !offset?.y;
  useEffect(() => {
    if (!fixed || !onFixedRow) return undefined;
    onFixedRow(rowRef.current);
    return () => onFixedRow(null);
  }, [fixed, onFixedRow]);
  const dragFrom = useRef<{ px: number; py: number; o: BarOffset } | null>(null);
  const onGripDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault(); e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragFrom.current = { px: e.clientX, py: e.clientY, o: fitRef.current };
    setDragging(fitRef.current);
  };
  const onGripMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragFrom.current;
    if (d) setDragging({ x: d.o.x + e.clientX - d.px, y: d.o.y + e.clientY - d.py });
  };
  const onGripUp = () => {
    if (!dragFrom.current) return;
    dragFrom.current = null;
    setDragging(null);
    onOffset?.(fitRef.current.x === 0 && fitRef.current.y === 0 ? null : fitRef.current);
  };
  /** The form holds a clip's saved feedback (not what was typed for this one). */
  const prefilled = useRef(false);
  const setAsking = (next: { target: NowPlaying; other: NowPlaying | null } | null) => {
    setAskingState(next);
    onAsking?.(next?.target ?? null);
    // Feedback already given on this clip opens for editing (TASK-3639).
    const mine = next ? myVotes[next.target.clipId] : undefined;
    if (mine?.verdict === "down") {
      setReasons(mine.reasons); setNote(mine.note ?? "");
      setImage(mine.imageUrl ? { src: mine.imageUrl, assetId: mine.imageAssetId } : null);
      prefilled.current = true;
    } else if (prefilled.current) {
      // Saved feedback belongs to its clip; switching or closing never carries it to another.
      clearForm();
    }
    if (mine?.verdict !== "down") prefilled.current = false;
  };
  // A thumb rates the clip showing when the press began, not when it ended (TASK-3626).
  const pressed = useRef<NowPlaying | null>(null);
  const grab = () => { pressed.current = current; };
  const take = () => {
    const target = pressed.current ?? current;
    pressed.current = null;
    return target;
  };
  const [reasons, setReasons] = useState<DownReason[]>([]);
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** An attached screenshot: a captured frame, picked or pasted file (data URL), or the vote's saved one. */
  const [image, setImage] = useState<{ src: string; assetId: string | null } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const attachFile = (file: File | null | undefined) => {
    if (!file || !file.type.startsWith("image/")) return;
    if (file.size > MAX_IMAGE_BYTES) { setStatus("Image is too large (10 MB max)"); return; }
    void readImageFile(file).then((src) => setImage({ src, assetId: null }), (e: Error) => setStatus(e.message));
  };
  const capture = () => {
    const shot = onCapture?.();
    if (shot) setImage({ src: shot, assetId: null }); else setStatus("Couldn't capture the avatar");
  };
  const clearForm = () => { setReasons([]); setNote(""); setImage(null); };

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
      ...(verdict === "down" && image ? (image.assetId ? { imageAssetId: image.assetId } : { image: image.src }) : {}),
    });
    setBusy(false);
    if (error) { setStatus(error); return; }
    setAsking(null); clearForm();
    setStatus(verdict === "up" ? `Liked ${target.label}` : `Noted: ${target.label}`);
  };

  /** Feedback this person already gave on the clip showing. */
  const voted = current ? myVotes[current.clipId] : undefined;
  const shown = pinned || held || asking != null;
  // Talking and gestures still win over a held idle clip; only the held clip itself is "Looping".
  const heldShowing = held && current?.slot === "idle" && (heldId == null || current.clipId === heldId);
  const chip = (on: boolean) => ({
    padding: "3px 8px", borderRadius: 999, cursor: "pointer",
    border: `1px solid ${on ? "rgba(138,124,255,.9)" : "rgba(255,255,255,.2)"}`,
    background: on ? "rgba(138,124,255,.35)" : "transparent", color: "inherit",
  }) as const;
  // TASK-3642: while the looped clip fades back in after talking, the bar never claims "Auto".
  const mode = heldShowing ? "Looping" : current?.slot === "idle" ? (held ? "Back to loop…" : "Auto") : current && SLOT_LABEL[current.slot];
  const controls = [
    { name: "Back", hint: "Previous clip", path: "M4 4h3v16H4zm16 0L8 12l12 8z", action: onBack, disabled: !canBack },
    { name: "Loop", hint: held ? "Looping this clip" : "Loop this clip", path: "M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z", color: "#a99cff", action: onLoop, disabled: !held && current?.slot !== "idle", pressed: held },
    { name: "Play", hint: "Resume automatic clips", path: "M5 3v18l15-9z", color: "#72e7bc", action: onResume, disabled: !held },
    { name: "Forward", hint: "Next clip", path: "M17 4h3v16h-3zM4 4l12 8-12 8z", action: onForward, disabled: !canForward },
  ];

  return (
    <div
      ref={rootRef}
      data-clip-review=""
      // Out of the way of a phone's message box, unless its own form is typed in.
      data-floats-over-page={formOpen ? undefined : ""}
      data-dragging={dragging ? "" : undefined}
      data-shown={shown ? "" : undefined}
      className="flex flex-col text-caption"
      style={{
        position, top, left: position === "absolute" ? "calc(8px + var(--app-nav-tab-left, 0px))" : 8,
        // A moved bar sits above the desktop window's chat bar, so dropping it there never hides it.
        zIndex: fit.x || fit.y || dragging ? 52 : 49,
        transform: fit.x || fit.y ? `translate(${fit.x}px, ${fit.y}px)` : undefined,
        // A fixed width (TASK-3626): the label flexes, so the buttons stay put as it, a
        // confirmation or the dialog change; a second tap lands on the same control.
        width: position === "absolute" ? "min(540px, calc(100% - 16px - var(--app-nav-tab-left, 0px) - var(--app-bot-rail-width, 0px)))" : "min(540px, calc(100% - 16px))",
        color: "#dfe3ff", gap: 6,
        // Taller than what a keyboard leaves (a phone held sideways): the form scrolls.
        maxHeight: formOpen ? `calc(var(--shell-height, 100dvh) - ${position === "absolute" ? COVER : "0px"} - 8px)` : undefined,
      }}
    >
      <style>{clipTransportStyles}</style>
      <div ref={rowRef} data-clip-row="">
        {onOffset && (
          <button type="button" data-clip-grip="" aria-label="Move clip bar" title="Drag to move · double-click to put back"
            style={{ cursor: dragging ? "grabbing" : "grab", touchAction: "none", padding: "0 4px", fontSize: 16, lineHeight: 1 }}
            onPointerDown={onGripDown} onPointerMove={onGripMove} onPointerUp={onGripUp} onPointerCancel={onGripUp}
            onDoubleClick={() => onOffset(null)}>⠿</button>
        )}
        <div className="clip-name" title={current ? `${clipLine(current)} · ${current.why}` : undefined}>
          <strong>{current?.label ?? "No clip playing"}{edited && <span data-clip-edited="" title="Your edited version plays" style={{ display: "inline", marginLeft: 6, fontWeight: 400, color: "#a99cff" }}>✎ edited</span>}</strong>
          <span>{mode}{voted && <span data-clip-voted="" style={{ display: "inline" }}>{` · You ${voted.verdict === "up" ? "👍" : "👎"}${voted.note || voted.imageAssetId ? " with " + [voted.note && "note", voted.imageAssetId && "image"].filter(Boolean).join(" + ") : ""}`}</span>}</span>
        </div>
        <div className="clip-keys" role="group" aria-label="Idle playback">
          {controls.map(({ name, hint, action, disabled, path, color, pressed }) => (
            <button key={name} type="button" title={hint} aria-label={name} aria-pressed={pressed}
              disabled={!action || disabled || asking != null} onClick={pressed ? undefined : action}>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill={color ?? "currentColor"}><path d={path} /></svg>
              {name}
            </button>
          ))}
        </div>
        <div className="clip-tools">
          <button type="button" title={voted?.verdict === "up" ? "You liked this" : "Good animation"} aria-label="Thumbs up" aria-pressed={voted?.verdict === "up"} disabled={!current || busy || !!asking}
            onPointerDown={grab} onClick={() => { const t = take(); if (t) void send(t, "up"); }}>👍</button>
          <button type="button" title={voted?.verdict === "down" ? "You flagged this: edit your feedback" : "Bad animation: say why"} aria-label="Thumbs down" aria-pressed={voted?.verdict === "down"} disabled={!current || busy || !!asking}
            onPointerDown={grab} onClick={() => { const t = take(); if (t) setAsking({ target: t, other: t === current ? previous : current }); }}>👎</button>
          {onEdit && (
            <button type="button" aria-label="Edit in pose editor" disabled={!current || !!asking}
              title="Edit this clip in the pose editor"
              onClick={() => { if (current) onEdit(current); }}>✏️</button>
          )}
          {edited && onRevert && (
            <button type="button" aria-label="Revert to original" disabled={!current || !!asking}
              title="Delete your edit and play the original clip"
              onClick={() => { if (current) onRevert(current); }}>↺</button>
          )}
          <button type="button" title={pinned ? "Unpin controls" : "Keep controls visible"}
            aria-label="Pin clip label" aria-pressed={pinned} onClick={() => setPinned(!pinned)}>📌</button>
        </div>
      </div>
      {status && <div role="status" style={{ background: "#101430", borderRadius: 6, padding: "4px 8px" }}>{status}</div>}
      {asking && (
        <div role="dialog" aria-label="What was wrong" className="min-h-0 overflow-y-auto overscroll-contain *:shrink-0" style={{ padding: 10, borderRadius: 8, background: "rgba(16,20,48,.97)", border: "1px solid rgba(138,124,255,.4)", display: "flex", flexDirection: "column", gap: 8 }}>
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
            onPaste={(e) => {
              const file = [...e.clipboardData.items].find((i) => i.type.startsWith("image/"))?.getAsFile();
              if (file) { e.preventDefault(); attachFile(file); }
            }}
            style={{ width: "100%", resize: "vertical", borderRadius: 6, padding: 6, background: "rgba(0,0,0,.3)", color: "inherit", border: "1px solid rgba(255,255,255,.2)" }} />
          <div data-clip-shot="" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {image ? (
              <span style={{ position: "relative", display: "inline-block" }}>
                <img src={image.src} alt="Attached screenshot" style={{ display: "block", height: 56, maxWidth: 120, objectFit: "cover", borderRadius: 6, border: "1px solid rgba(255,255,255,.2)" }} />
                <button type="button" aria-label="Remove screenshot" title="Remove screenshot" onClick={() => setImage(null)}
                  style={{ position: "absolute", top: -6, right: -6, width: 24, height: 24, borderRadius: 999, border: "1px solid rgba(255,255,255,.3)", background: "#101430", color: "inherit", cursor: "pointer", lineHeight: 1 }}>×</button>
              </span>
            ) : (
              <>
                {onCapture && <button type="button" style={chip(false)} onClick={capture}>📷 Capture frame</button>}
                <button type="button" style={chip(false)} onClick={() => fileInput.current?.click()}>Attach image</button>
              </>
            )}
            <input ref={fileInput} type="file" accept="image/*" hidden aria-label="Screenshot file"
              onChange={(e) => { attachFile(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
            <button type="button" style={chip(false)} onClick={() => { setAsking(null); clearForm(); }}>Cancel</button>
            <button type="button" style={chip(true)} disabled={busy || (!reasons.length && !note.trim() && !image)}
              onClick={() => void send(asking.target, "down")}>Send</button>
          </div>
        </div>
      )}
    </div>
  );
}
