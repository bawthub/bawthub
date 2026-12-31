/**
 * TASK-3044: everything about one utterance lives in the call's chat, as the
 * last item of the call bot's transcript, above any messages waiting for the
 * next turn (design: TASK-3029 prototype).
 *
 * While the caller speaks, their words form as their next message where it
 * will land, with Start over and Send now under it. During the review countdown the bubble
 * turns solid, its ring empties over the review time (an animated CSS custom
 * property, no script loop) and Cancel, Edit and Send now sit under it. When
 * the server sends it, the bubble stays as a plain sent message until the
 * real user message reaches the transcript, then the two swap in one render.
 * While the bot speaks, Stop sits under its reply.
 *
 * Nothing here writes to history or the chat store: the live words come from
 * the call store (liveUserText / pendingSubmit) and only the server sends.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Pencil, RotateCcw, Send, Square, X } from "lucide-react";
import { useVoiceCallControls, type PendingSubmit } from "../voiceCallControls";
import { RECONNECTING } from "../callReconnect";
import { callComposerEdit, useCallComposerHeld } from "../callComposer";
import { useNoMicSignal } from "../audioDeviceView";
import type { BotColorPalette } from "./botColors";
import { useCallEditsQueued } from "./queuedEdit";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import { UserBubbleFrame, userPlainBodyClass } from "./UserMessage";
import { clearCallLiveHandoff, markCallLiveHandoff } from "./callLiveHandoff";
import { isMessageAuthorSelf, type MessageAuthor } from "./messageAuthor";
import { GutterRow } from "./GutterRow";
import { composerOnScreen, useComposerPresence } from "./callComposerPresence";
import { emojiizeText, hasPotentiallyWideMarkdown, sanitizeMessageContent } from "@/lib/chatUtils";
import { cancelCappedFrame, requestCappedFrame } from "@/lib/cappedFrame";
// Styles: CallLiveMessage.css, imported by globals.css.

/** "done": the canonical message landed; renders nothing, and remembers the
 *  engine's stale live words (kept until response.created) so they don't reappear. */
type Kind = "speaking" | "settling" | "review" | "sent" | "done";
export interface LiveSlot {
  kind: Kind;
  text: string;
  pending?: PendingSubmit;
  /** The newest user message when the utterance began; a newer one is its sent copy. */
  after: { id: string; content: string } | null;
  /** The message sent before the utterance began; another one is its own. */
  sentBefore?: string | null;
  /** "sent": the live words it was sent with, "" once they clear. Any others are new speech. */
  live?: string;
  /** "speaking": said while the bot works or replies, so it isn't sent yet. */
  over?: boolean;
}
export interface LastUserMessage {
  id: string;
  content: string;
  /** The viewer's own message, not a bot relay or delivery. */
  self?: boolean;
  /** Waiting for the bot's next turn, so not the utterance unless its words match. */
  held?: boolean;
}

/** TASK-5047: the message the call said its last sent words become, and whether the transcript has it. */
export interface SentMessage { id: string; landed: boolean }

const SENT_PHASES = new Set(["waiting_llm", "streaming_text", "speaking_tts"]);
/** The live line has cleared by now (response.created), unless a live voice still holds a line. */
const REPLYING = new Set(["streaming_text", "speaking_tts"]);
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Next slot from the call's state. Pure, so the hand-offs are testable. */
export function nextLiveSlot(
  slot: LiveSlot | null,
  { here, live, pending, phase, lastUser, sentMessage }: { here: boolean; live: string; pending: PendingSubmit | null; phase: string; lastUser: LastUserMessage | null; sentMessage?: SentMessage | null },
): LiveSlot | null {
  if (!here) return null;
  const liveT = live.trim();
  // Remembers the pending payload too: the canonical row can land while the
  // review is still set, and that same payload must not rebuild a countdown.
  const done = (): LiveSlot => ({ kind: "done", text: liveT, after: lastUser, ...(pending ? { pending } : {}) });
  // Once this utterance's canonical message exists, the live slot is gone in
  // the same render, whatever the voice socket still holds.
  // Only once the call is sending it: before that (a countdown, or Send now
  // still on its way) a newer row is someone else's send (another window), and
  // the words must stay.
  if (slot && slot.kind !== "done" && SENT_PHASES.has(phase) && sentLanded(slot, lastUser, sentMessage)) return done();
  const fresh = !slot || slot.kind === "done";
  const begins = { after: lastUser, sentBefore: sentMessage?.id };
  const from = fresh ? begins : { after: slot.after, sentBefore: slot.sentBefore };
  // Review shows the server's transcript only (the live line still holds the
  // same words until response.created).
  if (pending) {
    // The finished utterance stays hidden until its payload clears or a new one arrives.
    if (slot?.kind === "done" && slot.pending === pending) return slot;
    return { kind: "review", text: pending.text, pending, ...from };
  }
  if (SENT_PHASES.has(phase)) {
    // TASK-4338: words said over the bot show as they are heard. Until the live line clears,
    // it still holds what was sent, and that isn't new speech.
    const over: LiveSlot = { kind: "speaking", text: live, ...begins, over: true };
    if (slot?.kind === "speaking" && slot.over) return liveT ? { ...over, ...from } : { kind: "sent", text: slot.text, ...from, live: "" };
    const was = slot?.kind === "done" ? slot.text : slot?.kind === "sent" ? slot.live ?? liveT : null;
    if (liveT && was !== null && liveT !== was && (!was || REPLYING.has(phase))) return over;
    if (!fresh) {
      if (slot.kind !== "sent") return { kind: "sent", text: slot.text, ...from, live: slot.kind === "speaking" ? slot.text.trim() : liveT };
      return { ...slot, live: liveT ? was! : "" };
    }
    if (slot?.kind === "done") return liveT ? slot : { ...slot, text: "" };
    if (!liveT) return null;
    // Mounted mid-turn: the canonical message may already be the newest.
    if (lastUser?.self && norm(lastUser.content) === norm(liveT)) return done();
    if (REPLYING.has(phase)) return over;
    return { kind: "sent", text: liveT, after: lastUser, live: liveT };
  }
  if (phase === "review" && !fresh) return slot; // review cleared, phase event a microtask behind
  // Send now marks the slot sent and the engine moves to "captured" while the
  // live line still holds the raw words: the sent bubble stays sent, rather
  // than turning back into a speaking bubble whose raw text never matches the
  // cleaned canonical row (a second copy of the message during the reply).
  if (!fresh && slot.kind === "sent" && phase === "captured") return slot;
  if (liveT) {
    if (slot?.kind === "done" && slot.text === liveT) return slot;
    return { kind: "speaking", text: live, ...from };
  }
  if (fresh) return null;
  // Back to listening with the live line cleared: the turn is over, so a sent
  // copy whose row never matched (cleaned text) doesn't linger.
  if (slot.kind === "sent") return phase === "listening" ? null : slot;
  // The words stopped: the server is transcribing, reviewing or sending them.
  if (phase === "captured") return slot.kind === "settling" ? slot : { kind: "settling", text: slot.text, ...from };
  if (phase === "review") return slot; // the phase event lands a microtask after the review clears
  return null; // back to listening: cancelled, discarded or moved to the draft
}

/**
 * The real user message for this utterance has reached the transcript: a
 * newer row that is the viewer's own and carries the submitted words (the
 * review transcript, or the live words when review is off). The server cleans
 * the words before saving them, so once sent the row is known by the id the
 * call gave it. Any other row (a bot relay, a message typed elsewhere) leaves
 * the live slot alone.
 */
export function sentLanded(slot: LiveSlot, lastUser: LastUserMessage | null, sentMessage?: SentMessage | null): boolean {
  const named = slot.kind === "sent" && !!sentMessage && sentMessage.id !== slot.sentBefore;
  if (named && sentMessage.landed) return true;
  if (!lastUser?.self) return false;
  if (slot.after && lastUser.id === slot.after.id) return false;
  // A live voice names no message, so there the next own row is taken for this
  // utterance. Not one queued while the caller spoke: the words would be gone
  // until theirs lands (TASK-5020).
  if (slot.kind === "sent" && !named) return (!!slot.after && !lastUser.held) || norm(lastUser.content) === norm(slot.text);
  const text = norm(slot.text);
  return !!text && norm(lastUser.content) === text;
}

/**
 * The newest user message the live slot hands off to. Pass the raw transcript
 * (TASK-3081): an utterance spoken mid-reply is saved as an interrupt and the
 * projected list moves it inside the reply, so it would never count as landed.
 * `self`: the viewer's own row, never a bot relay or delivery; a row with no
 * author yet still has to match the submitted words. `waiting`: the rows held
 * for the bot's next turn.
 */
export function newestUserMessage(
  messages: readonly { id?: string; role: string; content?: string | null; author?: MessageAuthor | null }[],
  viewer: string | null | undefined,
  waiting: readonly { id?: string }[] = [],
): LastUserMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user") return { id: m.id ?? String(i), content: m.content ?? "", self: !m.author || isMessageAuthorSelf(m.author, viewer), held: !!m.id && waiting.some((row) => row.id === m.id) };
  }
  return null;
}

function Chip({ icon, label, onClick, primary = false, disabled = false }: { icon: React.ReactNode; label: string; onClick: () => void; primary?: boolean; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={label} className={`call-live-chip${primary ? " pri" : ""}`}>
      {icon}{label}
    </button>
  );
}

/** TASK-3047: the bot's reply as spoken so far, the word being said lit (prototype .bub.bot + .hl). */
export function FollowerReply({ text }: { text: string }) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const last = words.pop()!;
  return (
    <div className="call-fol-reply" data-testid="call-follower-reply" aria-live="polite">
      <span>
        {words.length > 0 && `${words.join(" ")} `}
        <span className="call-fol-reply-word" data-testid="call-follower-spoken-word">{last}</span>
      </span>
    </div>
  );
}

const ICON = { className: "h-4 w-4", "aria-hidden": true } as const;

/** Glow that follows the caller's mic level (0 to 5 px). TASK-3465: sampled
 *  ~30 times a second on the shared capped scheduler and written only when the
 *  quantised level changes, so silence invalidates nothing. */
function useMicGlow(ref: React.RefObject<HTMLDivElement | null>, level: (() => number) | undefined, on: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!on || !el || !level) return;
    let id = 0, shown = -1;
    const draw = () => {
      const step = Math.round(Math.min(1, Math.max(0, level())) * 20);
      if (step !== shown) { shown = step; el.style.setProperty("--mic", (step / 20).toFixed(2)); }
      id = requestCappedFrame(draw);
    };
    id = requestCappedFrame(draw);
    return () => { cancelCappedFrame(id); el.style.removeProperty("--mic"); };
  }, [ref, level, on]);
}

/** Starts a review ring or number (call-live-burn) where the server's countdown is now, even when mounted mid-review. */
export function useReviewCountdown(ref: React.RefObject<HTMLElement | null>, pending: PendingSubmit | null) {
  useLayoutEffect(() => {
    if (!pending || !ref.current) return;
    const secs = Math.max(0.1, pending.seconds);
    const left = Math.max(0, Math.min(secs, (pending.deadline - Date.now()) / 1000));
    ref.current.style.setProperty("--call-live-delay", `${(left - secs).toFixed(2)}s`);
  }, [ref, pending]);
}
export function reviewCountdownStyle(pending: PendingSubmit): CSSProperties {
  const secs = Math.max(0.1, pending.seconds);
  return { "--call-live-secs": secs, "--call-live-steps": Math.max(1, Math.ceil(secs)) } as CSSProperties;
}

/** TASK-3779: a capped, scrolling body that keeps the newest words in view until the reader scrolls back. */
function LiveWords({ className, text, children }: { className: string; text: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <div
      ref={ref}
      className={`call-words-body ${className}`}
      tabIndex={0}
      role="region"
      aria-label="Your words"
      aria-live="polite"
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
      }}
    >
      {children}
    </div>
  );
}

/** The call's words on screen wait for the send keyword, so their bubble says why they aren't sent. */
export function useWordsAwaitKeyword(botId: string | null | undefined): boolean {
  const editingQueued = useCallEditsQueued(botId);
  const held = useCallComposerHeld((s) => !!botId && s.bot === botId) || editingQueued;
  // Once sent, the live words and payload can linger, but nothing waits any more (nextLiveSlot).
  // "captured": between the live words and their transcript, when neither is set.
  return useVoiceCallControls((s) => !SENT_PHASES.has(s.controls?.conversationPhase ?? "") && (s.pendingSubmit
    ? !!s.pendingSubmit.keyword
    : s.sendOnKeyword && !held && (!!s.liveUserText || s.controls?.conversationPhase === "captured")));
}

export function CallLiveMessage({ botId, lastUser, sentMessage, author, palette, isOutgoing, follower }: {
  botId: string;
  /** TASK-3047: shown in the follower card, away from the chat. There is no
   *  transcript to hand off to, so a sent utterance leaves at once, the reply's
   *  Stop sits at the card's left, and Edit opens the chat (onEdit).
   *  wordsOnly (TASK-3779, under the top bar): the caller's words and their
   *  actions, never the reply; the bar itself shows the countdown. */
  follower?: { onEdit: (bot: string) => void; wordsOnly?: boolean };
  lastUser: LastUserMessage | null;
  sentMessage?: SentMessage | null;
  /** The author and palette the sent message will render with (MessageList's presentation). */
  author: MessageAuthor;
  palette: BotColorPalette | null;
  isOutgoing: boolean;
}) {
  const bubbleSize = useChatBubbleSizeClasses();
  const controls = useVoiceCallControls((s) => s.controls);
  const live = useVoiceCallControls((s) => s.liveUserText);
  const pending = useVoiceCallControls((s) => s.pendingSubmit);
  // Off-chat there is no transcript bubble to light, so the card shows the
  // spoken reply itself (the chat lights the word in MessageList instead).
  const reply = useVoiceCallControls((s) => (follower ? s.botReply : ""));
  const stillHeard = useVoiceCallControls((s) => follower && s.botHeard);
  // The bubble under the call bar keeps its wording; only the call's chat says this.
  const noSignal = useNoMicSignal() && !follower;
  const editingQueued = useCallEditsQueued(botId);
  const held = useCallComposerHeld((s) => s.bot === botId) || editingQueued;
  // TASK-3130: the composer row's Stop interrupts the call reply too, so the
  // reply's own Stop shows only where this bot's composer is not on screen
  // (follower card, pop-out, avatar page, a covered or scrolled-away composer).
  const composerShown = useComposerPresence((s) => composerOnScreen(s.visible, botId, s.covered));
  const here = !!controls?.inCall && controls.callBot === botId;
  const phase = controls?.conversationPhase ?? "listening";
  const [slot, setSlot] = useState<LiveSlot | null>(null);
  // Derived in render too, so the sent copy and the live bubble never both show.
  const next = nextLiveSlot(slot, { here, live, pending, phase, lastUser, sentMessage });
  // Keep what was derived (React's "adjust state during render" pattern).
  if (next?.kind !== slot?.kind || next?.text !== slot?.text || next?.pending !== slot?.pending || next?.live !== slot?.live || next?.over !== slot?.over) setSlot(next);
  const shown = next?.kind === "done" || (follower && next?.kind === "sent") ? null : next;
  const bubRef = useRef<HTMLDivElement>(null);
  const msgRef = useRef<HTMLDivElement>(null);
  // TASK-4094: words waiting for the send keyword have no countdown.
  const reviewing = shown?.kind === "review" && !shown.pending?.keyword ? shown.pending ?? null : null;
  const sendKeyword = useVoiceCallControls((s) => (s.sendOnKeyword ? s.sendKeyword : ""));
  useReviewCountdown(msgRef, reviewing);
  useMicGlow(bubRef, controls?.micLevel, !!shown && shown.kind === "speaking" && !controls?.isMuted);
  // Whichever path the canonical message takes, the bubble on screen marks it;
  // once the bubble is gone (replaced, cancelled, call over) the mark clears.
  const markText = shown ? shown.text : null;
  useEffect(() => {
    if (follower) return;
    if (markText) markCallLiveHandoff(botId, markText);
    else clearCallLiveHandoff(botId);
  }, [botId, markText, follower]);
  useEffect(() => (follower ? undefined : () => clearCallLiveHandoff(botId)), [botId, follower]);
  if (!here || !controls) return null;

  const stop = (
    <div className="call-live-acts">
      <Chip icon={<Square {...ICON} fill="currentColor" />} label="Stop" onClick={() => controls.stopTalking()} />
    </div>
  );
  if (!shown) {
    if (follower?.wordsOnly) return null;
    const talking = phase === "speaking_tts" || phase === "streaming_text";
    if (!talking && !stillHeard) return null;
    if (!follower && composerShown) return null;
    return (
      <div className="call-live-slot" data-testid="call-live-reply">
        <div className="call-live theirs">
          {/* Design review (TASK-3044): left edge of the reply bubble, under its receipt
              line, through the same gutter the assistant turn uses. */}
          {follower && <FollowerReply text={reply} />}
          {follower ? talking && stop : <GutterRow showAvatar={false} author={author} isSelf={false} palette={null}>{stop}</GutterRow>}
        </div>
      </div>
    );
  }

  const sendNow = () => {
    const text = shown.text;
    if (controls.sendNow()) setSlot({ kind: "sent", text, after: shown.after, live: live.trim() });
  };
  const cancel = () => { if (controls.cancelPending()) setSlot(null); };
  const startOver = () => { if (controls.startOver()) setSlot(null); };
  // TASK-2990: Edit stops the countdown and moves the words into this bot's
  // composer, which is on screen here; later speech joins the same draft.
  const edit = () => {
    const bot = callComposerEdit();
    if (!bot) return;
    setSlot(null);
    follower?.onEdit(bot);
  };

  const review = shown.kind === "review" && shown.pending ? shown.pending : null;
  const style = reviewing ? reviewCountdownStyle(reviewing) : undefined;
  // Said from the first word to the last, so a long silence can't look sent.
  const waitsFor = review ? review.keyword : shown.kind !== "sent" && !held ? sendKeyword : "";
  // Speaking and settling: the user fill at ~35% with the emerald ring and mic
  // glow. Review: the full fill with the countdown ring. Sent: the real bubble.
  const ghost = shown.kind === "speaking" || shown.kind === "settling";
  const body = emojiizeText(sanitizeMessageContent(shown.text));
  const bodyClass = userPlainBodyClass(bubbleSize.userBody);
  const words = (
    <>
      <span data-testid="call-live-text">{body}</span>
      {shown.kind === "speaking" && !controls.reconnecting && <span className="call-live-eq" aria-hidden="true"><i /><i /><i /></span>}
    </>
  );
  return (
    <div className="call-live-slot" data-testid="call-live-slot">
      <div
        className={`call-live mine${reviewing ? " review" : review ? " waiting" : ""}`}
        ref={msgRef}
        data-testid="call-live-message"
        data-kind={shown.kind}
        style={style}
      >
        <UserBubbleFrame
          author={author}
          palette={palette}
          isOutgoing={isOutgoing}
          hasWideContent={hasPotentiallyWideMarkdown(body)}
          fill={ghost ? "ghost" : "full"}
          bubbleClassName={shown.kind === "sent" ? "" : "call-live-ring"}
          bubbleRef={bubRef}
        >
          {follower?.wordsOnly
            ? <LiveWords className={bodyClass} text={body}>{words}</LiveWords>
            : <div className={bodyClass} aria-live="polite">{words}</div>}
          {controls.reconnecting && <div className="call-live-unsent" role="status" data-testid="call-live-reconnecting">{RECONNECTING}</div>}
          {waitsFor && !controls.reconnecting && <div className="call-live-unsent" data-testid="call-live-unsent">{controls.isPaused ? "Not sent yet. Auto-reply is paused, so press Send now." : noSignal ? "Not sent yet. No mic signal, so press Send now." : `Not sent yet. Say “${waitsFor}” to send.`}</div>}
        </UserBubbleFrame>
        {shown.kind === "speaking" && held && (
          <div className="call-live-acts"><span className="call-live-note">{editingQueued ? "Adding to your queued message" : "Adding to your draft"}</span></div>
        )}
        {/* TASK-4094: talking and waiting swap at every pause, so one row serves both and
            every button keeps its place; Edit's and a settling Send now's stay empty. */}
        {waitsFor && (
          <div className="call-live-acts keyed">
            <Chip icon={<RotateCcw {...ICON} />} label="Start over" onClick={review ? cancel : startOver} />
            <span className={review ? undefined : "invisible"}>
              <Chip icon={<Pencil {...ICON} />} label="Edit" onClick={edit} />
            </span>
            <span className={shown.kind === "settling" ? "invisible" : undefined}>
              <Chip icon={<Send {...ICON} />} label="Send now" onClick={sendNow} disabled={controls.reconnecting} primary={!!review} />
            </span>
          </div>
        )}
        {ghost && !held && !waitsFor && (
          <div className="call-live-acts apart">
            <Chip icon={<RotateCcw {...ICON} />} label="Start over" onClick={startOver} />
            {/* Settling keeps Send now's space, so Start over never slides under a thumb aimed at it. */}
            <span className={shown.kind === "settling" ? "invisible" : undefined}>
              <Chip icon={<Send {...ICON} />} label="Send now" onClick={sendNow} disabled={controls.reconnecting} />
            </span>
          </div>
        )}
        {reviewing && (
          <div className="call-live-acts">
            {!follower?.wordsOnly &&<span className="call-live-cd" data-testid="call-live-countdown"><span className="call-live-cd-words">Sending in </span><span data-s={Math.ceil(reviewing.seconds)} /></span>}
            <Chip icon={<X {...ICON} />} label="Cancel" onClick={cancel} />
            <Chip icon={<Pencil {...ICON} />} label="Edit" onClick={edit} />
            <Chip icon={<Send {...ICON} />} label="Send now" onClick={sendNow} disabled={controls.reconnecting} primary />
          </div>
        )}
      </div>
    </div>
  );
}
