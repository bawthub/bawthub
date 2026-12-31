"use client";

/**
 * TASK-3135 layout A: what sits just above the avatar page's composer.
 *
 *  - Just sent: your message as a small bubble marked "Sent ✓", plus the
 *    bot's thinking dots until the reply starts.
 *  - Reply: a subtitle. Words already spoken are bright, the rest dim. The
 *    turn TTS sends audio only (no word timings), so the lit position is
 *    paced from the time the voice has actually been playing, at a typical
 *    speaking rate, and never runs ahead of the text that has arrived.
 *    Without a voice the whole reply is lit as it streams.
 *  - Done: the finished reply stays, dimmed, showing its last lines; scroll
 *    or swipe to read back. It clears when the next message is sent.
 *  - Nothing happening: the hint "Type, hold the mic, or start a call".
 *
 * Tapping the bubble or subtitle opens the full conversation.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";

/** TASK-3224: the caller's words in a call, as they're heard and once sent. */
export function CallHeardBubble({ text, sent = false }: { text: string; sent?: boolean }): React.ReactElement {
  return (
    <div className="self-end max-w-[78%] text-right" data-testid="avatar-call-heard">
      <span className="inline-block rounded-[14px] rounded-br-[4px] border border-indigo-400/40 bg-indigo-500/30 px-3 py-1.5 text-left text-body text-indigo-50 line-clamp-3">
        {text}
      </span>
      <span className="mt-0.5 block text-caption text-slate-400" aria-live="polite">
        {sent ? <>Sent <span className="text-emerald-300">✓</span></> : "Hearing you…"}
      </span>
    </div>
  );
}
import { useReplyText, type NewestReply } from "../chat/useMessageStreamState";
import { alignSpokenWord } from "../chat/voice/callSpokenWord";
import { cancelCappedFrame, requestCappedFrame } from "@/lib/cappedFrame";

/** Words per second the subtitle advances while the voice plays. */
export const WORDS_PER_SECOND = 2.6;
/** Words shown at once; long replies page through in windows of this size. */
const WINDOW = 22;

/** Rough markdown-to-speech text: what the voice reads, not how it renders. */
export function subtitleWords(markdown: string): string[] {
  const text = markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_~>|]/g, "");
  return text.split(/\s+/).filter(Boolean);
}

/** First word index of the window that holds word `lit` (the next to be said). */
export function subtitleWindowStart(lit: number, total: number): number {
  const at = Math.min(Math.max(lit, 0), Math.max(total - 1, 0));
  return Math.floor(at / WINDOW) * WINDOW;
}

interface Turn {
  id: string;
  user: string;
  reply: string;
  live: boolean;
}

export default function AvatarSubtitles({
  stream,
  speaking,
  voiceOn,
  botName,
  inCall,
  callReply = "",
  callHeard = "",
  callHeardSent = false,
  onOpenConversation,
  onStopVoice,
  getSpokenText,
  conversationVisible = false,
  hintRef,
}: {
  /** This bot's chat already owns the composer and send feedback. */
  conversationVisible?: boolean;
  /** This bot's newest reply, or null. */
  stream: NewestReply | null;
  /** The bot's voice is audibly playing. */
  speaking: boolean;
  /** A voice is set up, so replies are spoken (and lit as they are). */
  voiceOn: boolean;
  botName: string;
  inCall: boolean;
  /** The call's reply so far, already spoken word by word; "" between replies. */
  callReply?: string;
  /** TASK-3224: the caller's words heard so far in a call; "" when none. */
  callHeard?: string;
  /** The call has sent those words and is answering. */
  callHeardSent?: boolean;
  onOpenConversation: () => void;
  /** Silence the voice (and stop the turn if it is still running). */
  onStopVoice: () => void;
  /** Words the listener has heard this turn, or null without word timings. */
  getSpokenText?: () => string | null;
  /** The idle hint while it shows, so a bot switch can fade it under the name. */
  hintRef?: React.Ref<HTMLParagraphElement>;
}): React.ReactElement | null {
  // Keep the newest turn after its stream ends, so the reply can finish
  // being spoken and linger instead of vanishing with the stream.
  const [turn, setTurn] = useState<Turn | null>(null);
  const streamId = stream?.userMessageId ?? null;
  const streamUser = stream?.userMessage.content ?? "";
  const streamReply = useReplyText(stream);
  const streamLive = stream?.status === "streaming";
  const [prevKey, setPrevKey] = useState("");
  const key = `${streamId}|${streamReply.length}|${streamLive}`;
  if (stream && key !== prevKey) {
    setPrevKey(key);
    setTurn({ id: streamId ?? "", user: streamUser, reply: streamReply, live: streamLive });
  } else if (!stream && !callReply && turn?.live) {
    setTurn({ ...turn, live: false });
  }

  // During a call the reply comes from the call, not the chat stream. The
  // call sends each word as it is spoken and clears between replies, so a
  // non-empty reply after an empty one starts a new turn, and the finished
  // one stays when it clears.
  const [prevCallReply, setPrevCallReply] = useState("");
  const [callTurns, setCallTurns] = useState(0);
  if (callReply !== prevCallReply) {
    setPrevCallReply(callReply);
    if (callReply) {
      const n = prevCallReply ? callTurns : callTurns + 1;
      if (n !== callTurns) setCallTurns(n);
      setTurn({ id: `call-${n}`, user: "", reply: callReply, live: true });
    } else if (turn?.live) {
      setTurn({ ...turn, live: false });
    }
  }

  // Spoken-word cursor: advances only while audio plays, resets per turn.
  const [spokenMs, setSpokenMs] = useState(0);
  const [heard, setHeard] = useState<string | null>(null);
  const getSpokenTextRef = useRef(getSpokenText);
  useEffect(() => { getSpokenTextRef.current = getSpokenText; }, [getSpokenText]);
  const [prevTurnId, setPrevTurnId] = useState<string | null>(null);
  if ((turn?.id ?? null) !== prevTurnId) {
    setPrevTurnId(turn?.id ?? null);
    setSpokenMs(0);
    setHeard(null);
  }
  const lastTick = useRef<number | null>(null);
  useEffect(() => {
    if (!speaking) { lastTick.current = null; return; }
    let raf = 0;
    const tick = (now: number) => {
      const prev = lastTick.current;
      lastTick.current = now;
      if (prev !== null) setSpokenMs((ms) => ms + (now - prev));
      setHeard(getSpokenTextRef.current?.() ?? null);
      raf = requestCappedFrame(tick);
    };
    raf = requestCappedFrame(tick);
    return () => cancelCappedFrame(raf);
  }, [speaking]);

  // A finished reply stays (dimmed, scrollable) until the next message is
  // sent; the new turn replaces it.
  const words = useMemo(() => subtitleWords(turn?.reply ?? ""), [turn?.reply]);
  const shown = turn;
  const done = !!turn && !turn.live && !speaking && words.length > 0;
  const reviewRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = reviewRef.current;
    if (done && el) el.scrollTop = el.scrollHeight;
  }, [done, turn?.id]);

  const heardText = inCall ? callHeard.trim() : "";
  const callBubble = heardText ? <CallHeardBubble text={heardText} sent={callHeardSent} /> : null;

  // New words replace a finished reply, as the next sent message does. A turn
  // that ended without any (refused, failed, stopped) leaves nothing to show.
  if (!shown || (!shown.live && !words.length) || (callBubble && done)) {
    if (inCall) return callBubble ? <div className="flex flex-col">{callBubble}</div> : null;
    if (conversationVisible) return null;
    return (
      <p ref={hintRef} className="mx-auto w-fit text-center text-caption text-slate-500 [text-shadow:0_1px_6px_#000]">
        Type, hold the mic, or start a call
      </p>
    );
  }

  const waiting = shown.live && words.length === 0;
  // Spoken: paced by playing time. Done (nothing playing, stream over) or no
  // voice: everything that has arrived is lit.
  const finished = !shown.live && !speaking;
  // A call's words arrive as they are heard (TASK-3870), so all of them are lit.
  const lit = !voiceOn || finished || shown.id.startsWith("call-")
    ? words.length
    : heard !== null
      ? alignSpokenWord(heard.split(/\s+/), words) + 1
      : Math.min(words.length, Math.floor((spokenMs / 1000) * WORDS_PER_SECOND));
  const start = subtitleWindowStart(lit, words.length);
  const said = words.slice(start, Math.max(start, lit)).join(" ");
  const todo = words.slice(Math.max(start, lit), start + WINDOW).join(" ");
  // The conversation already shows the outgoing message and thinking state.
  if (waiting && conversationVisible && !inCall) return null;
  const showUser = shown.user && waiting && !inCall;

  return (
    <div className="flex flex-col gap-2.5">
      {showUser && (
        <button type="button" onClick={onOpenConversation} className="self-end max-w-[78%] text-right">
          <span className="inline-block rounded-[14px] rounded-br-[4px] border border-indigo-400/40 bg-indigo-500/30 px-3 py-1.5 text-left text-body text-indigo-50 line-clamp-3">
            {shown.user}
          </span>
          <span className="mt-0.5 block text-caption text-slate-400">
            Sent <span className="text-emerald-300">✓</span>
            {waiting ? ` · ${botName} is thinking…` : ""}
          </span>
        </button>
      )}
      {waiting ? (
        <div className="flex justify-center" aria-label={`${botName} is thinking`}>
          <span className="inline-flex gap-1 rounded-[14px] rounded-bl-[4px] border border-white/12 bg-slate-900/80 px-3 py-2.5">
            {[0, 1, 2].map((i) => (
              <i key={i} className="block h-1.5 w-1.5 animate-pulse rounded-full bg-slate-400" style={{ animationDelay: `${i * 160}ms` }} />
            ))}
          </span>
        </div>
      ) : done ? (
        <div className="flex flex-col items-center">
          <div
            ref={reviewRef}
            role="button"
            tabIndex={0}
            onClick={onOpenConversation}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenConversation(); } }}
            title="Scroll to read back · tap for the whole conversation"
            aria-label={`${botName}'s last reply. Scroll to read back, or open the whole conversation`}
            className="scrollbar-hide max-h-[calc(3lh+1rem)] max-w-full cursor-pointer overflow-y-auto overscroll-contain rounded-2xl bg-slate-950/35 px-4 py-2 text-center text-reading leading-snug text-white/60 transition-colors [mask-image:linear-gradient(to_bottom,transparent,#000_1.25rem)] [text-shadow:0_0_2px_#000,0_1px_4px_#000,0_0_10px_rgb(0_0_0/0.7)] hover:text-white focus-visible:text-white sm:text-subtitle"
          >
            {words.join(" ")}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center">
        <button
          type="button"
          onClick={onOpenConversation}
          title="Open the whole conversation"
          className="max-w-full rounded-2xl bg-slate-950/35 px-4 py-2 text-center text-reading leading-snug [text-shadow:0_0_2px_#000,0_1px_4px_#000,0_0_10px_rgb(0_0_0/0.7)] sm:text-subtitle"
        >
          <span className="text-white">{said}</span>
          {said && todo ? " " : ""}
          <span className="text-white/40">{todo}</span>
          {speaking && (
            <span className="mt-1 flex items-center justify-center gap-1.5 text-caption text-cyan-300 [text-shadow:none]">
              <span className="inline-flex h-2.5 items-center gap-0.5" aria-hidden>
                {[4, 9, 6, 10, 5].map((h, i) => (
                  <i key={i} className="block w-0.5 animate-pulse rounded-sm bg-cyan-300" style={{ height: h, animationDelay: `${i * 90}ms` }} />
                ))}
              </span>
              tap for the whole conversation
            </span>
          )}
        </button>
        {speaking && (
          <button
            type="button"
            onClick={onStopVoice}
            className="mt-1 rounded-full border border-white/12 bg-slate-900/70 px-2.5 py-0.5 text-caption text-white/70 hover:text-white"
          >
            Stop speaking
          </button>
        )}
        </div>
      )}
      {callBubble}
    </div>
  );
}
