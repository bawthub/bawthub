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
import { Mic, MicOff, MoreHorizontal, Pause, Pencil, PhoneOff, Play, Send, VolumeX, X } from "lucide-react";
import { callStallNotice, callStatusLabel, formatCallTime, REVIEW_SECONDS_CHOICES, SPEECH_RATE_CHOICES, useVoiceCallControls, type PendingSubmit, type VoiceCallControls } from "../voiceCallControls";
import { getChatDraft, useChatUiStore } from "./useChatUiStore";

// TASK-2785: 44 px touch targets, readable labels on every width.
const BUTTON =
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full px-3 min-h-11 min-w-11 text-body font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:opacity-40 disabled:cursor-not-allowed";
const ICON = "h-5 w-5";
const stop = (e: ReactPointerEvent) => e.stopPropagation();

/** Live mic level: bars scaled on each animation frame, no re-render. */
function MicMeter({ level, muted }: { level: () => number; muted: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (muted) return;
    let raf = 0;
    const draw = () => {
      const v = level();
      const bars = ref.current?.children;
      if (bars) {
        for (let i = 0; i < bars.length; i++) {
          const gain = [0.6, 1, 0.8, 0.5][i] ?? 1;
          (bars[i] as HTMLElement).style.transform = `scaleY(${Math.max(0.15, Math.min(1, v * gain * 1.6))})`;
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [level, muted]);
  return (
    <span ref={ref} data-testid="call-mic-meter" aria-hidden="true" title="Mic level" className={`flex h-5 shrink-0 items-center gap-0.5 ${muted ? "opacity-30" : ""}`}>
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="h-5 w-1 origin-center rounded-full bg-emerald-400 transition-transform duration-75" style={{ transform: "scaleY(0.15)" }} />
      ))}
    </span>
  );
}

/** Seconds left before a reviewed utterance is sent, ticking on animation frames. */
function Countdown({ pending }: { pending: PendingSubmit }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const left = Math.max(0, pending.deadline - Date.now());
      if (textRef.current) textRef.current.textContent = `Sending in ${Math.ceil(left / 1000)}s`;
      if (barRef.current) barRef.current.style.transform = `scaleX(${pending.seconds > 0 ? left / (pending.seconds * 1000) : 0})`;
      if (left > 0) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [pending]);
  return (
    <div className="flex flex-col gap-1">
      <span ref={textRef} className="text-body font-semibold text-sky-200 tabular-nums">Sending in {Math.ceil(pending.seconds)}s</span>
      <span className="block h-1.5 w-full overflow-hidden rounded-full bg-white/15">
        <span ref={barRef} className="block h-full w-full origin-left rounded-full bg-sky-400" />
      </span>
    </div>
  );
}

/** TASK-2785: the finished utterance, shown large with time to cancel, edit or send it. */
/** TASK-2788: reply speed in Options; hidden for voices that would ignore it. */
export function SpeechSpeedChoices({ controls, speechRate, onPick }: { controls: VoiceCallControls; speechRate: number; onPick: (r: number) => void }) {
  if (controls.voices.find((v) => v.id === controls.voiceId)?.speed !== true) return null;
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 font-semibold text-white">Speech speed</legend>
      <div className="flex flex-wrap gap-1.5">
        {SPEECH_RATE_CHOICES.map((r) => (
          <button
            key={r}
            type="button"
            role="menuitemradio"
            aria-checked={speechRate === r}
            onClick={() => onPick(r)}
            className={`${BUTTON} ${speechRate === r ? "bg-sky-500/40 text-white" : "bg-white/10 text-white/85 hover:bg-white/20"}`}
          >
            {r === 1 ? "Normal" : `${r}×`}
          </button>
        ))}
      </div>
      <span className="text-label text-white/60">Applies from {controls.botLabel}'s next reply.</span>
    </fieldset>
  );
}

export function PendingReview({ controls, pending }: { controls: VoiceCallControls; pending: PendingSubmit }) {
  const edit = () => {
    if (!controls.cancelPending()) return;
    const bot = controls.callBot;
    if (!bot) return;
    const draft = getChatDraft(bot);
    useChatUiStore.getState().setDraft(bot, draft ? `${pending.text} ${draft}` : pending.text);
  };
  return (
    <div
      data-testid="call-review"
      onPointerDown={stop}
      className="pointer-events-auto flex w-full flex-col gap-2 rounded-2xl border border-sky-300/40 bg-slate-900/95 px-4 py-3 text-white shadow-lg backdrop-blur-md"
    >
      <p aria-live="polite" className="max-h-40 overflow-y-auto break-words text-lg font-medium leading-snug sm:text-xl">{pending.text}</p>
      <Countdown pending={pending} />
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => controls.cancelPending()} className={`${BUTTON} bg-red-500/25 text-red-50 hover:bg-red-500/40`} title="Cancel">
          <X aria-hidden="true" className={ICON} /> Cancel
        </button>
        <button type="button" onClick={edit} className={`${BUTTON} bg-white/10 text-white hover:bg-white/20`} title="Edit in composer">
          <Pencil aria-hidden="true" className={ICON} /> Edit
        </button>
        <button type="button" onClick={() => controls.sendNow()} className={`${BUTTON} bg-sky-500/30 text-sky-50 hover:bg-sky-500/45`} title="Send now">
          <Send aria-hidden="true" className={ICON} /> Send now
        </button>
      </div>
    </div>
  );
}

export function VoiceCallBarView({ controls, onDragStart, corner = "br" }: { controls: VoiceCallControls | null; onDragStart?: (e: ReactPointerEvent) => void; corner?: CallBarCorner }) {
  const reviewSeconds = useVoiceCallControls((s) => s.reviewSeconds);
  const setReviewSeconds = useVoiceCallControls((s) => s.setReviewSeconds);
  const speechRate = useVoiceCallControls((s) => s.speechRate);
  const setSpeechRate = useVoiceCallControls((s) => s.setSpeechRate);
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
  const botTalking = speaking || conversationPhase === "streaming_text";
  const canSendNow = conversationPhase === "listening" || conversationPhase === "review";

  return (
    <div
      role="status"
      aria-label={`Call with ${botLabel}`}
      data-testid="call-bar"
      onPointerDown={onDragStart}
      className="pointer-events-auto relative z-10 flex w-[min(34rem,100%)] max-w-full touch-none select-none flex-col gap-2 rounded-2xl border border-white/15 bg-slate-900/90 p-2.5 text-body text-white/90 shadow-lg backdrop-blur-md cursor-grab active:cursor-grabbing"
    >
      <div className="flex min-w-0 items-center gap-2 px-1">
        <span
          aria-hidden="true"
          className={`h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399] ${speaking ? "animate-pulse" : ""}`}
        />
        <span className="min-w-0 shrink truncate text-base font-semibold text-white">
          Call with {botLabel} · <span className="tabular-nums">{formatCallTime(callDuration)}</span>
        </span>
        <span aria-live="polite" className={`ml-auto min-w-0 truncate text-body ${stall ? "text-amber-200" : "text-white/75"}`} title={stall ?? undefined}>
          {stall ?? status}
        </span>
        {inCall && <MicMeter level={controls.micLevel} muted={isMuted} />}
      </div>
      {/* Wraps to two rows on phones; labels stay visible. */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => controls.setMuted(!isMuted)}
          disabled={!inCall}
          aria-pressed={isMuted}
          className={`${BUTTON} ${isMuted ? "bg-amber-500/30 text-amber-50" : "bg-white/10 text-white hover:bg-white/20"}`}
          title={isMuted ? "Unmute" : "Mute"}
        >
          {isMuted ? <MicOff aria-hidden="true" className={ICON} /> : <Mic aria-hidden="true" className={ICON} />}
          {isMuted ? "Unmute" : "Mute"}
        </button>
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => controls.setPaused(!isPaused)}
          disabled={!inCall}
          aria-pressed={isPaused}
          className={`${BUTTON} ${isPaused ? "bg-amber-500/30 text-amber-50" : "bg-white/10 text-white hover:bg-white/20"}`}
          title={isPaused ? "Resume auto-reply" : "Pause auto-reply"}
        >
          {isPaused ? <Play aria-hidden="true" className={ICON} /> : <Pause aria-hidden="true" className={ICON} />}
          {isPaused ? "Resume" : "Pause"}
        </button>
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => controls.sendNow()}
          disabled={!inCall || !canSendNow}
          className={`${BUTTON} bg-white/10 text-white hover:bg-white/20`}
          title="Send now"
        >
          <Send aria-hidden="true" className={ICON} />
          Send
        </button>
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => controls.stopTalking()}
          disabled={!inCall || !botTalking}
          className={`${BUTTON} bg-white/10 text-white hover:bg-white/20`}
          title="Stop talking"
        >
          <VolumeX aria-hidden="true" className={ICON} />
          Stop
        </button>
        {/* Not `relative`: the menu anchors to the whole bar's edge, so a left or
            right dock keeps it inside the pane at narrow split widths. */}
        <div ref={menuRef} className="shrink-0" onPointerDown={stop}>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            disabled={!inCall}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            className={`${BUTTON} ${menuOpen ? "bg-white/25" : "bg-white/10"} text-white hover:bg-white/20`}
            title="Call options"
          >
            <MoreHorizontal aria-hidden="true" className={ICON} />
            Options
          </button>
          {menuOpen && (
            <div
              role="menu"
              data-placement={corner}
              // Open toward the pane's interior so a top or left dock never clips the menu.
              className={`absolute ${corner[0] === "t" ? "top-full mt-2" : "bottom-full mb-2"} ${corner[1] === "r" ? "right-0" : "left-0"} z-30 flex w-72 max-w-full flex-col gap-3 rounded-xl border border-white/15 bg-slate-900 p-3 text-body text-white/90 shadow-sm`}
            >
              <label className="flex flex-col gap-1">
                <span className="font-semibold text-white">Voice</span>
                <select
                  value={controls.voiceId ?? ""}
                  onChange={(e) => controls.setVoice(e.target.value || null)}
                  className="min-h-11 rounded-lg border border-white/15 bg-slate-800 px-2 text-body text-white"
                >
                  {!controls.voiceId && <option value="">Bot default</option>}
                  {controls.voices.map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
              </label>
              <SpeechSpeedChoices controls={controls} speechRate={speechRate} onPick={setSpeechRate} />
              <fieldset className="flex flex-col gap-1">
                <legend className="mb-1 font-semibold text-white">Review before sending</legend>
                <div className="flex flex-wrap gap-1.5">
                  {REVIEW_SECONDS_CHOICES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      role="menuitemradio"
                      aria-checked={reviewSeconds === s}
                      onClick={() => setReviewSeconds(s)}
                      className={`${BUTTON} ${reviewSeconds === s ? "bg-sky-500/40 text-white" : "bg-white/10 text-white/85 hover:bg-white/20"}`}
                    >
                      {s === 0 ? "Off" : `${s}s`}
                    </button>
                  ))}
                </div>
                <span className="text-label text-white/60">Time to cancel or edit what was heard before it goes to {botLabel}.</span>
              </fieldset>
            </div>
          )}
        </div>
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => {
            setMenuOpen(false);
            controls.toggleCall();
          }}
          disabled={!inCall}
          className={`${BUTTON} ml-auto bg-red-500/30 text-red-50 hover:bg-red-500/45 focus-visible:ring-red-300/70`}
          title="Hang up"
        >
          <PhoneOff aria-hidden="true" className={ICON} />
          Hang up
        </button>
      </div>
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
  // TASK-2785: shown only while the server holds the utterance in review.
  const pendingRaw = useVoiceCallControls((s) => s.pendingSubmit);
  const pending = controls?.conversationPhase === "review" ? pendingRaw : null;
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
        {inCall && (pending || live) && (
          <div
            ref={captionRef}
            data-testid="call-caption-anchor"
            className={`pointer-events-none absolute w-[min(28rem,calc(100vw-1.5rem))] ${above ? "bottom-full mb-2" : "top-full mt-2"} ${right ? "right-0 flex justify-end" : "left-0 flex justify-start"}`}
          >
            {pending ? <PendingReview controls={controls} pending={pending} /> : <LiveUserTranscript text={live} />}
          </div>
        )}
      </div>
    </div>
  );
}
