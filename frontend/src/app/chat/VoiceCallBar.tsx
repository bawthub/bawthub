/**
 * TASK-2428: the floating call bar over the chat pane.
 *
 * Absolutely positioned (out of layout, so the chat never reflows when a call
 * starts or the caller speaks). Floats freely over the pane above the
 * composer: it stays where it is dropped, on screen, across reloads. Shows the
 * bot, timer and status with mute, options and hang-up, plus a large live
 * caption of the caller's words. Hidden when no call.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { Mic, MicOff, MoreHorizontal, PhoneOff } from "lucide-react";
import { callStallNotice, callStatusLabel, formatCallTime, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

const BUTTON =
  "inline-flex shrink-0 items-center justify-center gap-1 rounded-full px-2 py-0.5 min-h-8 min-w-8 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70";

export function VoiceCallBarView({ controls, onDragStart, corner = "br" }: { controls: VoiceCallControls | null; onDragStart?: (e: ReactPointerEvent) => void; corner?: CallBarCorner }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menuOpen]);

  // Stall detection rides the call's own per-second timer: remember the
  // call time at which the current phase began (React "previous value" pattern).
  const phaseNow = controls?.conversationPhase;
  const [phaseMark, setPhaseMark] = useState<{ phase: typeof phaseNow; at: number }>({ phase: phaseNow, at: controls?.callDuration ?? 0 });
  if (phaseMark.phase !== phaseNow) setPhaseMark({ phase: phaseNow, at: controls?.callDuration ?? 0 });

  if (!controls || (!controls.inCall && !controls.isStarting)) return null;
  const { inCall, isStarting, botLabel, callDuration, isMuted, isPaused, conversationPhase } = controls;
  const status = isStarting && !inCall ? "Connecting…" : callStatusLabel(conversationPhase, isPaused, isMuted);
  const stall = inCall ? callStallNotice(conversationPhase, Math.max(0, callDuration - phaseMark.at), botLabel) : null;
  const speaking = conversationPhase === "speaking_tts";

  return (
    <div
      role="status"
      aria-label={`Call with ${botLabel}`}
      data-testid="call-bar"
      onPointerDown={onDragStart}
      className="pointer-events-auto relative z-10 flex max-w-full touch-none select-none items-center gap-2 rounded-full border border-white/15 bg-slate-900/80 px-3 py-1.5 text-caption text-white/90 shadow-lg backdrop-blur-md cursor-grab active:cursor-grabbing"
    >
      <span
        aria-hidden="true"
        className={`h-2 w-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399] ${speaking ? "animate-pulse" : ""}`}
      />
      <span className="shrink-0 font-semibold text-white">
        <span className="hidden sm:inline">Call with {botLabel} · </span>
        <span className="tabular-nums">{formatCallTime(callDuration)}</span>
      </span>
      <span className="flex min-w-0 flex-1 items-center">
        <span aria-live="polite" className={`truncate ${stall ? "text-amber-200" : "text-white/65"}`} title={stall ?? undefined}>
          {stall ?? status}
        </span>
      </span>
      <button
        type="button"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => controls.setMuted(!isMuted)}
        disabled={!inCall}
        aria-pressed={isMuted}
        className={`${BUTTON} ${isMuted ? "bg-amber-500/25 text-amber-100" : "text-white/85 hover:bg-white/10"}`}
        title={isMuted ? "Unmute" : "Mute"}
      >
        {isMuted ? <MicOff aria-hidden="true" className="h-3.5 w-3.5" /> : <Mic aria-hidden="true" className="h-3.5 w-3.5" />}
        <span className="hidden sm:inline">{isMuted ? "Unmute" : "Mute"}</span>
      </button>
      {/* Not `relative`: the menu anchors to the whole bar's edge, so a left or
          right dock keeps it inside the pane at narrow split widths. */}
      <div ref={menuRef} className="shrink-0" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          disabled={!inCall}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className={`${BUTTON} ${menuOpen ? "bg-white/10" : ""} text-white/85 hover:bg-white/10`}
          title="Call options"
        >
          <MoreHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Options</span>
        </button>
        {menuOpen && (
          <div
            role="menu"
            data-placement={corner}
            // Open toward the pane's interior so a top or left dock never clips the menu.
            className={`absolute ${corner[0] === "t" ? "top-full mt-2" : "bottom-full mb-2"} ${corner[1] === "r" ? "right-0" : "left-0"} z-30 w-56 max-w-full rounded-xl border border-white/15 bg-slate-900 p-1 text-caption text-white/85 shadow-sm`}
          >
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={isPaused}
              onClick={() => controls.setPaused(!isPaused)}
              className="block w-full rounded-md px-3 py-1.5 text-left hover:bg-white/10"
            >
              {isPaused ? "☑" : "☐"} Pause auto-reply
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={conversationPhase !== "listening"}
              onClick={() => {
                controls.sendNow();
                setMenuOpen(false);
              }}
              className="block w-full rounded-md px-3 py-1.5 text-left hover:bg-white/10 disabled:opacity-50"
            >
              Send now (skip pause)
            </button>
          </div>
        )}
      </div>
      <button
        type="button"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => {
          setMenuOpen(false);
          controls.toggleCall();
        }}
        disabled={!inCall}
        className={`${BUTTON} bg-red-500/25 text-red-100 hover:bg-red-500/40 focus-visible:ring-red-300/70`}
        title="Hang up"
      >
        <PhoneOff aria-hidden="true" className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Hang up</span>
      </button>
    </div>
  );
}

/** The caller's words as they're heard: a large, high-contrast caption
 *  attached to the floating call bar. Settles into the chat message at turn end. */
export function LiveUserTranscript({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  // Follow the newest words when a long utterance outgrows the capped caption.
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text]);
  if (!text) return null;
  return (
    <p
      ref={ref}
      aria-live="polite"
      data-testid="call-live-transcript"
      className="pointer-events-auto max-h-40 w-full overflow-y-auto break-words rounded-2xl border border-white/15 bg-slate-900/85 px-4 py-3 text-lg font-medium leading-snug text-white shadow-lg backdrop-blur-md sm:text-xl"
    >
      {text}
    </p>
  );
}

export type CallBarCorner = "bl" | "br" | "tl" | "tr";
/** Free-float position: fractions (0..1) of the room the bar has to move in
 *  the pane, so any saved value stays fully on screen at any pane size. */
export type CallBarPos = { fx: number; fy: number };
const POS_KEY = "bawthub.callBar.pos";
const DEFAULT_POS: CallBarPos = { fx: 1, fy: 1 };
const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1);

export function readCallBarPos(): CallBarPos {
  try {
    const v = JSON.parse(window.localStorage.getItem(POS_KEY) ?? "null") as Partial<CallBarPos> | null;
    return v && typeof v.fx === "number" && typeof v.fy === "number" ? { fx: clamp01(v.fx), fy: clamp01(v.fy) } : DEFAULT_POS;
  } catch { return DEFAULT_POS; }
}

function saveCallBarPos(pos: CallBarPos) {
  try { window.localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch { /* private mode */ }
}

/** Drop point to position: the bar's new offset, clamped to the free room. */
export function dragPos(start: { left: number; top: number }, dx: number, dy: number, room: { width: number; height: number }): CallBarPos {
  const fx = room.width > 0 ? Math.min(room.width, Math.max(0, start.left + dx)) / room.width : 0;
  const fy = room.height > 0 ? Math.min(room.height, Math.max(0, start.top + dy)) / room.height : 0;
  return { fx, fy };
}

/** Horizontal nudge that keeps a caption of `width` inside the room. */
export function captionShift(left: number, width: number, roomLeft: number, roomWidth: number): number {
  if (left < roomLeft) return roomLeft - left;
  const over = left + width - (roomLeft + roomWidth);
  return over > 0 ? -Math.min(over, left - roomLeft) : 0;
}

/** Which way the options menu opens, from the bar's quadrant. */
export function menuCorner(pos: CallBarPos): CallBarCorner {
  return `${pos.fy < 0.5 ? "t" : "b"}${pos.fx >= 0.5 ? "r" : "l"}` as CallBarCorner;
}

/** TASK-2615: keep hang-up reachable. A bar whose hang-up button is off-screen
 *  or covered (e.g. under a mobile header) drops to the bottom of the pane,
 *  just above the composer, keeping its horizontal place. */
export function reachablePos(
  pos: CallBarPos,
  hang: { left: number; top: number; width: number; height: number },
  viewportW: number,
  viewportH: number,
  hitsHangUp: (x: number, y: number) => boolean,
): CallBarPos {
  if (pos.fy >= 1 || (hang.width === 0 && hang.height === 0)) return pos;
  const cx = hang.left + hang.width / 2, cy = hang.top + hang.height / 2;
  const onScreen = cx >= 0 && cy >= 0 && cx <= viewportW && cy <= viewportH;
  return onScreen && hitsHangUp(cx, cy) ? pos : { fx: pos.fx, fy: 1 };
}

/** Split screen: the pane whose bot is on (or starting) the call owns it. If
 *  that pane is closed or collapsed, the first mounted pane hosts the bar so
 *  hang-up stays reachable; the call itself is never retargeted. */
export function callBelongsToPane(controls: Pick<VoiceCallControls, "callBot"> | null, requestedBot: string | null, botId?: string | null, panes: string[] = []): boolean {
  const owner = controls?.callBot ?? requestedBot;
  if (!botId || !owner || owner === botId) return true;
  return !panes.includes(owner) && panes[0] === botId;
}

/** Floating overlay; `bottomOffset` keeps it above the composer stack. */
export function VoiceCallBar({ bottomOffset = 0, botId }: { bottomOffset?: number; botId?: string | null }) {
  const controls = useVoiceCallControls((s) => s.controls);
  const live = useVoiceCallControls((s) => s.liveUserText);
  const requestedBot = useVoiceCallControls((s) => s.requestedBot);
  const [pos, setPos] = useState<CallBarPos>(readCallBarPos);
  const [dragging, setDragging] = useState(false);
  const panes = useVoiceCallControls((s) => s.panes);
  const registerPane = useVoiceCallControls((s) => s.registerPane);
  const rootRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  // Fit the caption to the room and slide it back inside horizontally; the
  // bar itself never moves for the caption.
  useLayoutEffect(() => {
    const cap = captionRef.current, room = rootRef.current?.parentElement;
    if (!cap || !room) return;
    const r = room.getBoundingClientRect();
    cap.style.width = `${Math.min(448, r.width)}px`;
    cap.style.transform = "";
    const c = cap.getBoundingClientRect();
    const dx = captionShift(c.left, c.width, r.left, r.width);
    if (dx) cap.style.transform = `translateX(${dx}px)`;
  });
  useEffect(() => (botId ? registerPane(botId) : undefined), [botId, registerPane]);
  // This pane is actually rendering the bar (ownership and visibility).
  const active = !!controls && (controls.inCall || controls.isStarting) && callBelongsToPane(controls, requestedBot, botId, panes);
  // TASK-2615: hang-up must stay reachable. Checked after every render
  // (ownership/visibility changes) and, while the bar is off the bottom, on
  // viewport, pane/bar size and page-overlay (nav/header) changes.
  const recheck = useRef<() => void>(() => {});
  useLayoutEffect(() => { recheck.current = () => {
    if (!active || dragging || pos.fy >= 1) return;
    const hang = rootRef.current?.querySelector<HTMLElement>('[title="Hang up"]');
    if (!hang || typeof document.elementFromPoint !== "function") return;
    const next = reachablePos(pos, hang.getBoundingClientRect(), window.innerWidth, window.innerHeight,
      (x, y) => { const hit = document.elementFromPoint(x, y); return !!hit && hang.contains(hit); });
    if (next === pos) return;
    setPos(next);
    saveCallBarPos(next);
  }; recheck.current(); });
  const watch = active && pos.fy < 1;
  useEffect(() => {
    if (!watch) return;
    let raf = 0;
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => recheck.current()); };
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    const bar = rootRef.current;
    const room = bar?.parentElement;
    if (ro && room) ro.observe(room);
    if (ro && bar) ro.observe(bar);
    const mo = typeof MutationObserver === "function" ? new MutationObserver(schedule) : null;
    mo?.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"], childList: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [watch]);
  if (!controls || (!controls.inCall && !controls.isStarting)) return null;
  if (!callBelongsToPane(controls, requestedBot, botId, panes)) return null;
  const inCall = controls.inCall;

  // Free float: the bar follows the pointer, stays inside the pane above the
  // composer, and stays exactly where it is dropped (no snapping).
  const onDragStart = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const bar = rootRef.current;
    const room = bar?.parentElement;
    if (!bar || !room) return;
    const b = bar.getBoundingClientRect(), r = room.getBoundingClientRect();
    const start = { left: b.left - r.left, top: b.top - r.top };
    const free = { width: r.width - b.width, height: r.height - b.height };
    const before = pos;
    const sx = e.clientX, sy = e.clientY;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture?.(e.pointerId);
    setDragging(true);
    let last = before;
    const move = (ev: PointerEvent) => { last = dragPos(start, ev.clientX - sx, ev.clientY - sy, free); setPos(last); };
    const end = (ev: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
      setDragging(false);
      // A cancelled gesture (browser took over a flick) has no real drop point.
      if (ev.type === "pointercancel") { setPos(before); return; }
      last = dragPos(start, ev.clientX - sx, ev.clientY - sy, free);
      setPos(last);
      saveCallBarPos(last);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };

  const above = pos.fy >= 0.5;
  const right = pos.fx >= 0.5;
  // Percent offsets of the room with a matching self-translate keep the whole
  // bar inside the room for any fraction, with no measuring at render.
  const style: CSSProperties = {
    left: `${pos.fx * 100}%`,
    top: `${pos.fy * 100}%`,
    transform: `translate(${-pos.fx * 100}%, ${-pos.fy * 100}%)`,
  };
  return (
    <div className="pointer-events-none absolute inset-x-3 top-3 z-30" style={{ bottom: bottomOffset + 8 }}>
      <div
        ref={rootRef}
        data-testid="call-overlay"
        data-pos={`${pos.fx.toFixed(3)},${pos.fy.toFixed(3)}`}
        style={style}
        className="pointer-events-none absolute flex w-max max-w-full"
      >
        <VoiceCallBarView controls={controls} onDragStart={onDragStart} corner={menuCorner(pos)} />
        {/* The bar is the positioned anchor; the caption floats beside it so
            switching sides never moves the bar under the pointer. */}
        {inCall && live && (
          <div
            ref={captionRef}
            data-testid="call-caption-anchor"
            className={`pointer-events-none absolute w-[min(28rem,calc(100vw-1.5rem))] ${above ? "bottom-full mb-2" : "top-full mt-2"} ${right ? "right-0 flex justify-end" : "left-0 flex justify-start"}`}
          >
            <LiveUserTranscript text={live} />
          </div>
        )}
      </div>
    </div>
  );
}
