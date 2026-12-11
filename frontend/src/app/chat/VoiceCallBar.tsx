/**
 * TASK-2428: the floating call bar over the chat pane.
 *
 * Absolutely positioned (out of layout, so the chat never reflows when a call
 * starts or the caller speaks). Floats freely over the pane above the
 * composer: it stays where it is dropped, on screen, across reloads. Shows the
 * bot, timer and status with mute, options and hang-up. Live words show in
 * the chat bubbles (TASK-2948); the pop-out keeps its caption. Hidden when no call.
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, Mic, MicOff, Pause, Pencil, PhoneOff, PictureInPicture2, Play, RotateCcw, Send, Settings, Square, UserRound, X } from "lucide-react";
import { canPopOutCall, dockCall, popOutCall, useCallPopout } from "./callPopout";
import { CallLayer } from "./CallLayer"; import { CallBarResizeHandle, type CallBarSize } from "./callBarResize"; import { useBalancedGrid } from "./callBarGrid";
import ChatVoiceSection from "./voice/ChatVoiceSection";
import { useChatVoicePrefs } from "./voice/useChatVoicePrefs";
import { BotReplyCaption, LiveUserTranscript } from "./CallCaption";
import { closeCallReplay, playCallReplay, useCallReplay } from "./callReplay";
import { CallReplayRow, ChimesCheckbox, Countdown, MicMeter, SpeakerButton } from "./callBarParts";
import { inNativeShell } from "../nativeShell/nativeShell";
import { callStopNote } from "../callAudioDiagnostics";
import { CALL_VOLUME_KEY, loadCallVolume, callStallNotice, callStatusLabel, formatCallTime, QUIET_CHECK_CHOICES, REVIEW_SECONDS_CHOICES, SPEECH_RATE_CHOICES, useVoiceCallControls, type PendingSubmit, type VoiceCallControls } from "../voiceCallControls";
import { callComposerEdit, useCallComposerHeld } from "../callComposer";
import { HeldDraftNotice } from "./CallHeldDraft";
import { useNavigate } from "react-router-dom";
import { useLiveAvatarEnabled, useLiveAvatarPrefs } from "../avatar/live/useLiveAvatarPrefs";
import { useLiveAvatarAvailable } from "../avatar/live/useLiveAvatarAvailable";

// TASK-2870: the live avatar docks on top of the bar; loaded only when switched on.
const LiveAvatarDock = lazy(() => import("../avatar/live/LiveAvatarOverlay"));

// TASK-2785: 44 px touch targets, readable labels on every width.
const BUTTON =
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full px-3 min-h-11 min-w-11 text-body font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:opacity-40 disabled:cursor-not-allowed";
const ICON = "h-5 w-5";
/**
 * TASK-2863: the slim row's controls, half the old bar's size.
 * TASK-2951: a button may shrink down to its icon (labels truncate), so a long
 * label such as a Bluetooth device's name can't push Mute or Hang up past the bar.
 */
const ROW_BUTTON =
  "inline-flex min-w-8 shrink items-center justify-center gap-1 rounded-full px-2 h-full min-h-8 text-label font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:opacity-40 disabled:cursor-not-allowed";
// TASK-2981: icons grow with the button when the bar is resized taller.
const ROW_ICON = "h-[clamp(1rem,45%,2.25rem)] w-auto aspect-square shrink-0";
/**
 * TASK-2863: button text shows only when the bar is wide enough for all of it.
 * TASK-2951: the width needed is fixed for the whole call (the phone app can show
 * eight buttons, a browser seven), so the row can't jump when a button appears.
 */
const LABEL_WEB = "hidden min-w-0 truncate @[32rem]:block";
const LABEL_APP = "hidden min-w-0 truncate @[44rem]:block";
const stop = (e: ReactPointerEvent) => e.stopPropagation();
const NO_BACKDROP_BLUR: CSSProperties = { backdropFilter: "none", WebkitBackdropFilter: "none" };

/** TASK-2785: the finished utterance, shown large with time to cancel, edit or send it. */
/** TASK-2788: reply speed in Options; hidden for voices that would ignore it. */
export function SpeechSpeedChoices({ controls, speechRate, onPick }: { controls: VoiceCallControls; speechRate: number; onPick: (r: number) => void }) {
  if (controls.voices.find((v) => v.id === controls.voiceId)?.speed !== true) return null;
  return (
    <SettingRow label="Speech speed" hint={`Applies from ${controls.botLabel}'s next reply.`}>
      <select aria-label="Speech speed" value={speechRate} onChange={(e) => onPick(Number(e.target.value))} className={ROW_SELECT}>
        {SPEECH_RATE_CHOICES.map((r) => (
          <option key={r} value={r}>{r === 1 ? "Normal" : `${r}×`}</option>
        ))}
      </select>
    </SettingRow>
  );
}

const ROW_SELECT = "h-9 max-w-[55%] rounded-md border border-cyan-200/25 bg-slate-800 px-2 text-right text-label text-cyan-100 focus:border-cyan-300/60 focus:outline-none";

/** TASK-2959: one compact row, label left and its current value right; the explanation is the row's tooltip. */
function SettingRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <label title={hint} className="flex min-h-11 items-center gap-3 border-t border-white/5 px-4 first:border-t-0">
      <span className="min-w-0 flex-1 truncate text-label text-white/90">{label}</span>
      {children}
    </label>
  );
}

export function PendingReview({ controls, pending }: { controls: VoiceCallControls; pending: PendingSubmit }) {
  const navigate = useNavigate();
  // TASK-2990: Edit stops the countdown, puts the words in the call bot's
  // composer and opens that chat from wherever the caller is.
  const edit = () => {
    const bot = callComposerEdit();
    if (bot) navigate(`/chat/${encodeURIComponent(bot)}`);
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

export function VoiceCallBarView({ controls, onDragStart, corner = "br", onPopOut, popped = false, avatarAvailable = false }: { controls: VoiceCallControls | null; onDragStart?: (e: ReactPointerEvent) => void; corner?: CallBarCorner; onPopOut?: () => void; popped?: boolean; /** TASK-2952: the live avatar service answers. */ avatarAvailable?: boolean }) {
  const LABEL = inNativeShell() ? LABEL_APP : LABEL_WEB;
  const reviewSeconds = useVoiceCallControls((s) => s.reviewSeconds);
  const setReviewSeconds = useVoiceCallControls((s) => s.setReviewSeconds);
  const quietCheckSeconds = useVoiceCallControls((s) => s.quietCheckSeconds);
  const voiceFilter = useVoiceCallControls((s) => s.voiceFilter);
  const setVoiceFilter = useVoiceCallControls((s) => s.setVoiceFilter);
  const setQuietCheckSeconds = useVoiceCallControls((s) => s.setQuietCheckSeconds);
  const speechRate = useVoiceCallControls((s) => s.speechRate);
  const setSpeechRate = useVoiceCallControls((s) => s.setSpeechRate);
  // One Volume for the bot's voice: the chat menu's shared slider drives call audio too.
  const { volume: sharedVolume, setVolume: setSharedVolume } = useChatVoicePrefs(controls?.callBot ?? "");
  const setCallVolume = useVoiceCallControls((s) => s.setVolume);
  useEffect(() => {
    // Migrate the retired call-only volume once, preferring it over the chat value.
    try {
      if (globalThis.localStorage?.getItem(CALL_VOLUME_KEY) != null) {
        setSharedVolume(Math.max(0.25, loadCallVolume()));
        globalThis.localStorage.removeItem(CALL_VOLUME_KEY);
      }
    } catch { /* private mode */ }
  }, [setSharedVolume]);
  useEffect(() => { setCallVolume(sharedVolume); }, [sharedVolume, setCallVolume]);
  const replayable = useCallReplay((s) => s.availableSec > 0);
  const replayOpen = useCallReplay((s) => s.open);
  const [menuOpen, setMenuOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const grid = useBalancedGrid(rowRef);
  const avatarOn = useLiveAvatarEnabled(controls?.callBot);
  const setAvatarOn = useLiveAvatarPrefs((s) => s.setEnabled);
  // TASK-2934: the settings popup is portalled and dismisses from its own
  // backdrop; a bar-level outside-tap listener would close it on every tap inside.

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
      // The glass is all but opaque, so its backdrop blur shows nothing, yet the
      // bar is on screen for a whole call and the blur re-ran with every frame
      // the meter drew, heating phones (TASK-2951).
      style={NO_BACKDROP_BLUR}
      className={`@container chat-settings-popover pointer-events-auto relative z-10 flex min-h-0 w-full flex-1 touch-none select-none ${corner[0] === "b" ? "flex-col-reverse" : "flex-col"} gap-1 rounded-xl border border-cyan-200/20 p-1 text-body text-white/90 ${onDragStart ? "cursor-grab active:cursor-grabbing" : ""}`}
    >
      {/* TASK-2863: one slim row that never wraps. Narrower bars drop text
          first (labels, then status and "Call with"), never controls. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
        {/* TASK-2863: title bar on top of the controls. */}
        <div data-testid="call-bar-title" className="relative flex min-w-0 items-center justify-center gap-2 border-b border-white/10 px-8 pb-1 pt-0.5 @[14rem]:px-12">
          {/* TASK-2871: pop out to its own window (desktop Chrome/Edge), upper left. */}
          {onPopOut && (
            <button
              type="button"
              aria-label={popped ? "Back to the app" : "Pop out call"}
              title={popped ? "Back to the app" : "Pop out into its own window"}
              data-testid="call-popout"
              aria-pressed={popped}
              onPointerDown={stop}
              onClick={onPopOut}
              className="absolute left-0 top-0 flex h-8 w-8 items-center justify-center rounded-full text-white/60 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
            >
              <PictureInPicture2 aria-hidden="true" className={`h-3.5 w-3.5 ${popped ? "rotate-180" : ""}`} />
            </button>
          )}
          <span
            aria-hidden="true"
            className={`h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399] ${speaking ? "animate-pulse" : ""}`}
          />
          {/* The compact (two-by-two) bar keeps only the time: "Call with" would spill out of it. */}
          <span className="min-w-0 shrink-0 truncate text-body font-semibold text-white">
            <span className="hidden @[14rem]:inline">Call with {botLabel} · </span>
            <span className="tabular-nums">{formatCallTime(callDuration)}</span>
          </span>
          <span aria-live="polite" className={`hidden min-w-0 truncate text-label @[18rem]:inline ${stall ? "text-amber-200" : "text-emerald-300/90"}`} title={stall ?? status}>
            {stall ?? status}
          </span>
          {inCall && <span className="hidden @[10rem]:flex"><MicMeter level={controls.micLevel} muted={isMuted} /></span>}
          {/* TASK-2870: subtle avatar switch, upper right. */}
          {controls.callBot && avatarAvailable && (
            <button
              type="button"
              role="switch"
              aria-checked={avatarOn}
              aria-label="Live avatar"
              title={avatarOn ? "Hide live avatar" : "Show live avatar"}
              data-testid="call-avatar-switch"
              onPointerDown={stop}
              onClick={() => setAvatarOn(controls.callBot!, !avatarOn)}
              className="absolute right-0 top-0 flex h-8 items-center gap-1 rounded-full px-1 text-white/60 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
            >
              <UserRound aria-hidden="true" className="h-3.5 w-3.5" />
              <span aria-hidden="true" className={`relative h-3.5 w-6 rounded-full transition ${avatarOn ? "bg-cyan-500/70" : "bg-white/20"}`}>
                <span className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-white transition-all ${avatarOn ? "left-3" : "left-0.5"}`} />
              </span>
            </button>
          )}
        </div>
      <div
        ref={rowRef}
        data-testid="call-bar-row"
        data-cols={grid.cols || undefined}
        style={{ ...(grid.cols ? { gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))` } : {}), ["--last-span" as string]: grid.lastSpan }}
        className="grid min-h-0 min-w-0 flex-1 auto-rows-fr grid-cols-[repeat(auto-fit,minmax(2.75rem,1fr))] items-stretch justify-items-stretch gap-1 [&>*:last-child]:[grid-column:span_var(--last-span)]"
      >
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => controls.setMuted(!isMuted)}
          disabled={!inCall}
          aria-pressed={isMuted}
          className={`${ROW_BUTTON} ${isMuted ? "bg-amber-600 text-white" : "bg-slate-700 text-white hover:bg-slate-600"}`}
          title={isMuted ? "Unmute" : "Mute"}
        >
          {isMuted ? <MicOff aria-hidden="true" className={ROW_ICON} /> : <Mic aria-hidden="true" className={ROW_ICON} />}
          <span className={LABEL}>{isMuted ? "Unmute" : "Mute"}</span>
        </button>
        <SpeakerButton disabled={!inCall} buttonClass={ROW_BUTTON} iconClass={ROW_ICON} labelClass={LABEL} />
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => controls.setPaused(!isPaused)}
          disabled={!inCall}
          aria-pressed={isPaused}
          className={`${ROW_BUTTON} ${isPaused ? "bg-amber-600 text-white" : "bg-slate-700 text-white hover:bg-slate-600"}`}
          title={isPaused ? "Resume auto-reply" : "Pause auto-reply"}
        >
          {isPaused ? <Play aria-hidden="true" className={ROW_ICON} /> : <Pause aria-hidden="true" className={ROW_ICON} />}
          <span className={LABEL}>{isPaused ? "Resume" : "Pause"}</span>
        </button>
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => controls.sendNow()}
          disabled={!inCall || !canSendNow}
          className={`${ROW_BUTTON} bg-slate-700 text-white hover:bg-slate-600`}
          title="Send now"
        >
          <Send aria-hidden="true" className={ROW_ICON} />
          <span className={LABEL}>Send</span>
        </button>
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => controls.stopTalking()}
          disabled={!inCall || !botTalking}
          className={`${ROW_BUTTON} bg-slate-700 text-white hover:bg-slate-600`}
          title="Stop talking"
        >
          <Square aria-hidden="true" fill="currentColor" className={ROW_ICON} />
          <span className={LABEL}>Stop</span>
        </button>
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => (replayOpen ? closeCallReplay() : playCallReplay())}
          disabled={!inCall || !replayable || botTalking}
          aria-pressed={replayOpen}
          className={`${ROW_BUTTON} ${replayOpen ? "bg-sky-600 text-white" : "bg-slate-700 text-white hover:bg-slate-600"}`}
          title="Replay last reply"
        >
          <RotateCcw aria-hidden="true" className={ROW_ICON} />
          <span className={LABEL}>Replay</span>
        </button>
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => setMenuOpen((v) => !v)}
          disabled={!inCall}
          aria-expanded={menuOpen}
          aria-controls="call-settings-panel"
          className={`${ROW_BUTTON} ${menuOpen ? "bg-sky-600 text-white" : "bg-slate-700 text-white hover:bg-slate-600"}`}
          title="Call settings"
        >
          <Settings aria-hidden="true" className={ROW_ICON} />
          {menuOpen ? <ChevronUp aria-hidden="true" className={`h-3 w-3 ${LABEL}`} /> : <ChevronDown aria-hidden="true" className={`h-3 w-3 ${LABEL}`} />}
        </button>
        <button
          type="button"
          onPointerDown={stop}
          onClick={() => {
            setMenuOpen(false); callStopNote("bar-hang-up");
            controls.toggleCall();
          }}
          disabled={!inCall}
          className={`${ROW_BUTTON} bg-red-600 text-white hover:bg-red-500 focus-visible:ring-red-300/70`}
          title="Hang up"
        >
          <PhoneOff aria-hidden="true" className={ROW_ICON} />
          <span className={LABEL}>Hang up</span>
        </button>
      </div>
      </div>
      {replayOpen && <CallReplayRow />}
      {/* TASK-2863: the gear opens the chat menu's own Voice popup (same shell, same
          layering above the bot bar), with the call settings added below the picker.
          Portalled so the bar's stacking context can't trap it under the bot bar. */}
      {/* TASK-2934: React bubbles portal events to the bar; a tap here must not
          start a bar drag (pointer capture would swallow the row's click). */}
      {menuOpen && controls.callBot && createPortal(
        <div className="contents" onPointerDown={stop}>
        <ChatVoiceSection selectedBot={controls.callBot} onClose={() => setMenuOpen(false)} extra={
        <div
          id="call-settings-panel"
          data-testid="call-settings"
          data-placement={corner}
          className="flex flex-col text-label text-white/90"
        >
          {/* TASK-2959: each setting is one row showing its current value. */}
          <SpeechSpeedChoices controls={controls} speechRate={speechRate} onPick={setSpeechRate} />
          <SettingRow label="Check in when quiet" hint={`${botLabel} speaks up after this much silence.`}>
            <select
              aria-label="Check in when quiet"
              value={quietCheckSeconds}
              onChange={(e) => setQuietCheckSeconds(Number(e.target.value))}
              className={ROW_SELECT}
            >
              {QUIET_CHECK_CHOICES.map((s) => (
                <option key={s} value={s}>{s === 0 ? "Off" : s < 60 ? `After ${s} seconds` : `After ${s / 60} minute${s === 60 ? "" : "s"}`}</option>
              ))}
            </select>
          </SettingRow>
          <SettingRow label="Review before sending" hint={`Time to cancel or edit what was heard before it goes to ${botLabel}.`}>
            <select
              aria-label="Review before sending"
              value={reviewSeconds}
              onChange={(e) => setReviewSeconds(Number(e.target.value))}
              className={ROW_SELECT}
            >
              {REVIEW_SECONDS_CHOICES.map((s) => (
                <option key={s} value={s}>{s === 0 ? "Off" : `${s} seconds`}</option>
              ))}
            </select>
          </SettingRow>
          <SettingRow label="Only my voice" hint="Ignore other people talking nearby. Turning it off also forgets your voice, so it relearns it.">
            <input type="checkbox" aria-label="Only my voice" checked={voiceFilter} onChange={(e) => setVoiceFilter(e.target.checked)} className="h-5 w-5 accent-cyan-400" />
          </SettingRow>
          {inNativeShell() && (
            <SettingRow label="Status chimes" hint="Soft sounds for connected, sent, thinking, your turn and ended, for when you can't look at the screen.">
              <ChimesCheckbox />
            </SettingRow>
          )}
        </div>
        } />
        </div>,
        document.body,
      )}
    </div>
  );
}

export { callBelongsToPane, dragPos, menuCorner, reachablePos, readCallBarPos, type CallBarCorner, type CallBarPos } from "./callBarPosition";
import { DEFAULT_CALL_BAR_POS, callBelongsToPane, dragPos, menuCorner, reachablePos, readCallBarPos, readCallBarWidth, readCallBarHeight, saveCallBarPos, type CallBarCorner, type CallBarPos } from "./callBarPosition";

/** Floating overlay; `bottomOffset` keeps it above the composer stack. */
export function VoiceCallBar({ bottomOffset = 0, botId }: { bottomOffset?: number; botId?: string | null }) {
  const controls = useVoiceCallControls((s) => s.controls);
  // TASK-2952: a saved "on" renders nothing while the avatar service is down.
  const avatarSaved = useLiveAvatarEnabled(controls?.callBot);
  const avatarAvailable = useLiveAvatarAvailable();
  const avatarEnabled = avatarAvailable && avatarSaved;
  const live = useVoiceCallControls((s) => s.liveUserText);
  // TASK-2990: after Edit, speech goes into this bot's draft.
  const heldBot = useCallComposerHeld((s) => (s.bot && s.bot === controls?.callBot ? s.bot : null));
  const botReply = useVoiceCallControls((s) => s.botReply);
  // TASK-2785: shown only while the server holds the utterance in review.
  const pendingRaw = useVoiceCallControls((s) => s.pendingSubmit);
  const pending = controls?.conversationPhase === "review" ? pendingRaw : null;
  const requestedBot = useVoiceCallControls((s) => s.requestedBot);
  const [pos, setPos] = useState<CallBarPos>(readCallBarPos);
  const [dragging, setDragging] = useState(false);
  const [size, setSize] = useState<CallBarSize>(() => ({ width: readCallBarWidth(), height: readCallBarHeight() }));
  const panes = useVoiceCallControls((s) => s.panes);
  const registerPane = useVoiceCallControls((s) => s.registerPane);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => (botId ? registerPane(botId) : undefined), [botId, registerPane]);
  // This pane is actually rendering the bar (ownership and visibility).
  const owns = !!controls && (controls.inCall || controls.isStarting) && callBelongsToPane(controls, requestedBot, botId, panes);
  // TASK-2871: while popped out, the unit renders in the pop-out window instead.
  const popWin = useCallPopout((s) => s.win);
  useEffect(() => { if (popWin && !controls?.inCall && !controls?.isStarting) dockCall(); }, [popWin, controls?.inCall, controls?.isStarting]);
  const active = owns && !popWin;
  // TASK-2615: hang-up must stay reachable. Checked after every render
  // (ownership/visibility changes) and, while the bar is off the bottom, on
  // viewport, pane/bar size and page-overlay (nav/header) changes.
  const recheck = useRef<() => void>(() => {});
  useLayoutEffect(() => { recheck.current = () => {
    if (!active || dragging || pos.fy >= 1) return;
    const hang = rootRef.current?.querySelector<HTMLElement>('[title="Hang up"]');
    if (!hang || typeof document.elementFromPoint !== "function") return;
    // TASK-2870: the bar's top row (avatar switch) must stay reachable too, or
    // turning the avatar off at the top can leave the switch under the header.
    const root = rootRef.current;
    let next = reachablePos(pos, hang.getBoundingClientRect(), window.innerWidth, window.innerHeight,
      (x, y) => { const hit = document.elementFromPoint(x, y); return !!hit && hang.contains(hit); });
    const toggle = root?.querySelector<HTMLElement>('[role="switch"]');
    if (next === pos && toggle && root) next = reachablePos(pos, toggle.getBoundingClientRect(), window.innerWidth, window.innerHeight,
      (x, y) => { const hit = document.elementFromPoint(x, y); return !!hit && root.contains(hit); });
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
    // TASK-2981: no page-wide MutationObserver; it fired on every streamed token.
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      ro?.disconnect();
    };
  }, [watch]);
  if (!controls || (!controls.inCall && !controls.isStarting)) return null;
  if (!callBelongsToPane(controls, requestedBot, botId, panes)) return null;
  const inCall = controls.inCall;
  const avatarBot = inCall ? controls.callBot : null;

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
      // A tap (no real movement) is not a placement: keep the default unsaved.
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) { setPos(before); return; }
      last = dragPos(start, ev.clientX - sx, ev.clientY - sy, free);
      setPos(last);
      saveCallBarPos(last);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };

  // TASK-2870: with the avatar docked on top, the transcript always sits below.
  const docked = avatarEnabled && !!avatarBot;
  const popCaption = inCall && (pending || live || heldBot || botReply);
  const captionView = (below: boolean) =>
    pending ? <PendingReview controls={controls} pending={pending} /> : live && heldBot ? <div className="flex w-full flex-col"><LiveUserTranscript text={live} above={!below} /><HeldDraftNotice bot={heldBot} /></div> : heldBot ? <HeldDraftNotice bot={heldBot} /> : live ? <LiveUserTranscript text={live} above={!below} /> : <BotReplyCaption text={botReply} above={!below} highlight={["speaking_tts", "streaming_text"].includes(controls.conversationPhase)} />;

  if (popWin) {
    // TASK-2871: the same unit, stacked avatar / bar / transcript, filling the window.
    return createPortal(
      <div data-testid="call-popout-unit" className="flex min-h-screen w-full flex-col bg-slate-950 p-1 text-white">
        {docked && (
          <Suspense fallback={null}>
            <LiveAvatarDock key={avatarBot} bot={avatarBot} />
          </Suspense>
        )}
        <div className={docked ? "[&>[data-testid=call-bar]]:!rounded-t-none" : ""}>
          <VoiceCallBarView controls={controls} corner="tl" onPopOut={dockCall} popped avatarAvailable={avatarAvailable} />
        </div>
        {popCaption && (
          <div data-testid="call-caption-anchor" className="pointer-events-none -mt-px flex [&_[data-testid^=call-]]:rounded-t-none [&_[data-testid^=call-]]:border-t-0">
            {captionView(true)}
          </div>
        )}
      </div>,
      popWin.document.body,
    );
  }
  const onPopOut = canPopOutCall() ? () => void popOutCall(rootRef.current) : undefined;
  // TASK-2990: the caller's live words and the review show on the bar itself,
  // so they're readable on any page; the spoken word is lit in the reply.
  const caption = inCall && !!(pending || live || heldBot);
  const above = !docked && pos.fy >= 0.5;
  const right = pos.fx >= 0.5;
  // Percent offsets of the room with a matching self-translate keep the whole
  // bar inside the room for any fraction, with no measuring at render.
  const style: CSSProperties = {
    left: `${pos.fx * 100}%`,
    top: `${pos.fy * 100}%`,
    // TASK-2981: the room is the whole pane, composer included, so the bar can be
    // dropped anywhere; only the unsaved first-use spot sits above the composer.
    transform: `translate(${-pos.fx * 100}%, calc(${-pos.fy * 100}% - ${pos === DEFAULT_CALL_BAR_POS ? bottomOffset : 0}px))`,
    ...(size.width ? { width: `min(${size.width}px, 100%)` } : {}),
    // A floor, not a fixed height: the bar never cuts off its own content.
    ...(size.height ? { minHeight: `min(${size.height}px, 100%)` } : {}),
  };
  return (
    <CallLayer bottomOffset={bottomOffset}>{/* TASK-2863: free float over the whole pane, composer included; TASK-2977: top layer */}
      <div
        ref={rootRef}
        data-testid="call-overlay"
        data-pos={`${pos.fx.toFixed(3)},${pos.fy.toFixed(3)}`}
        style={style}
        data-docked={docked ? "true" : undefined}
        className={`pointer-events-none absolute flex w-[min(48rem,100%)] flex-col ${docked ? "[&>[data-testid=call-bar]]:!rounded-t-none" : ""} ${caption ? (above ? "[&_[data-testid=call-bar]]:!rounded-sm [&_[data-testid=call-bar]]:!rounded-t-none" : "[&_[data-testid=call-bar]]:!rounded-sm [&_[data-testid=call-bar]]:!rounded-b-none") : ""}`}
      >
        {docked && (
          <div onPointerDown={onDragStart} className="touch-none select-none cursor-grab active:cursor-grabbing">
            <Suspense fallback={null}>
              <LiveAvatarDock key={avatarBot} bot={avatarBot} />
            </Suspense>
          </div>
        )}
        <VoiceCallBarView controls={controls} onDragStart={onDragStart} corner={menuCorner(pos)} onPopOut={onPopOut} avatarAvailable={avatarAvailable} />
        <CallBarResizeHandle rootRef={rootRef} right={right} top={pos.fy >= 0.5} onSize={setSize} onActive={setDragging} />
        {/* TASK-2863: the caption docks to the bar at the bar's own width, so
            it is never cut off at the pane edge whichever corner it sits in. */}
        {caption && (
          <div
            data-testid="call-caption-anchor"
            data-side={right ? "right" : "left"}
            className={`pointer-events-none flex ${docked ? "-mt-px [&_[data-testid^=call-]]:border-t-0 [&_[data-testid^=call-]]:rounded-t-none" : above ? "absolute inset-x-0 bottom-full -mb-px [&_[data-testid^=call-]]:border-b-0 [&_[data-testid^=call-]]:rounded-b-none" : "absolute inset-x-0 top-full -mt-px [&_[data-testid^=call-]]:border-t-0 [&_[data-testid^=call-]]:rounded-t-none"}`}
          >
            {captionView(!above)}
          </div>
        )}
      </div>
    </CallLayer>
  );
}
