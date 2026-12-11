"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import { ChevronDown, Mic, Phone, Square, X } from "lucide-react";
import { PreferencesProvider } from "@/lib/preferences";
import { useBotBySlug, isAgentBot } from "@/lib/useBots";
import { useBotColors } from "@/app/chat/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { VoiceCapabilityProvider } from "../../VoiceCapability";
import { ChatStreamProvider, useChatStream } from "../../chat/stream/ChatStreamContext";
import { useChatStreamActions } from "../../chat/stream/chatStreamActions";
import { useAppStore } from "../../useAppStore";
import { useLastBot } from "../../useLastBot";
import { useStreamingVoice } from "../../chat/useStreamingVoice";
import { useChatVoiceControls } from "../../chat/useChatVoiceControls";
import { botVoice } from "../../chat/voice/botVoice";
import { useViewerAuthor } from "../../chat/useViewerAuthor";
import { BotAvatar } from "../../chat/BotAvatar";
import { sendDirectMessage } from "../../chat/directMessage/sendDirectMessage";
import { useHomeBotOrder } from "../../(app)/(dashboard)/useHomeBotOrder";
import { ASSISTANT_BOT_KEY, assistantBot } from "../NativeShellBridge";
import { onShellEvent, shellCall } from "../nativeShell";
import { createEarconPlayer, playEarcon } from "../earcons";
import { stopAllPlayback } from "../playbackLock";
import { assistSpeechNote } from "../../callAudioDiagnostics";
import { useUnifiedEventStream } from "../../chat/useUnifiedEventStream";
import { assistLiveLine, useAssistLive } from "./assistLive";
import { AssistOrb } from "./AssistOrb";
import {
  ASSIST_REPLY_TIMEOUT_MS,
  assistCloseDelayMs,
  assistReducer,
  assistSnapshot,
  initialAssistState,
} from "./assistFlow";

/**
 * TASK-2951: the phone's assistant button. The app shell opens this page in a
 * compact see-through bar over whatever is on screen (AssistActivity), sized
 * to fit: one row (orb, bot, controls), the question, and the reply as it
 * streams; it only grows when the reply does. Android hears the
 * question (native speech recognition), this page sends the text to the
 * assistant bot, shows and speaks the reply, and closes. A living orb carries
 * the state: it ripples with your voice, orbits while the bot thinks, and
 * pulses with its voice. The phone button continues as a full call.
 *
 * Only the providers the sheet needs: no nav, no call engine. It does open the
 * app stream for its one bot (TASK-2976), so it shows what the bot is really
 * doing and picks up a queued question's reply.
 */
export default function AssistPage() {
  return (
    <PreferencesProvider>
      <VoiceCallProvider>
        <VoiceCapabilityProvider>
          <ChatStreamProvider>
            <AssistSheet />
          </ChatStreamProvider>
        </VoiceCapabilityProvider>
      </VoiceCallProvider>
    </PreferencesProvider>
  );
}

const close = () => void shellCall("assistClose").catch(() => window.history.back());
const toCall = () => void shellCall("assistToCall").catch(() => {});
const listenAgain = () => void shellCall("assistListen").catch(() => {});

/** The mic's loudness from the shell (0..1), smoothed by the orb. */
function useMicLevel(question: string) {
  const level = useRef(0);
  const lastEvent = useRef(0);
  const bump = useRef(0);
  useEffect(() => onShellEvent<{ level?: number }>("assistLevel", (d) => {
    level.current = typeof d?.level === "number" ? d.level : 0;
    lastEvent.current = performance.now();
  }), []);
  // An app without mic levels: each new word gives the orb a nudge.
  useEffect(() => { bump.current = performance.now(); }, [question]);
  return useCallback(() => {
    const now = performance.now();
    if (now - lastEvent.current < 400) return level.current;
    const since = now - bump.current;
    return since < 600 ? 0.55 * (1 - since / 600) : 0;
  }, []);
}

/** The reply voice's loudness (0..1) from the shared output analyser. */
function useVoiceLevel(getAnalyser: () => AnalyserNode | null) {
  const buf = useRef<Uint8Array<ArrayBuffer> | null>(null);
  return useCallback(() => {
    const a = getAnalyser();
    if (!a) return 0;
    if (!buf.current || buf.current.length !== a.fftSize) buf.current = new Uint8Array(a.fftSize);
    a.getByteTimeDomainData(buf.current);
    let sum = 0;
    for (const v of buf.current) sum += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / buf.current.length) * 4);
  }, [getAnalyser]);
}

const SHEET_CSS = `
@keyframes bh-assist-rise { from { opacity: 0; transform: translateY(10px); filter: blur(4px); } to { opacity: 1; transform: none; filter: none; } }
@keyframes bh-assist-in { from { opacity: 0; transform: translateY(18px) scale(0.98); } to { opacity: 1; transform: none; } }
.bh-assist-rise { animation: bh-assist-rise 420ms cubic-bezier(.2,.8,.2,1) both; }
.bh-assist-in { animation: bh-assist-in 360ms cubic-bezier(.2,.8,.2,1) both; }
.bh-assist-shimmer { background: linear-gradient(90deg, rgba(255,255,255,.45) 0%, #fff 45%, rgba(255,255,255,.45) 90%); background-size: 200% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: bh-assist-shimmer 1.6s linear infinite; }
@keyframes bh-assist-shimmer { from { background-position: 100% 0; } to { background-position: -100% 0; } }
@media (prefers-reduced-motion: reduce) { .bh-assist-rise, .bh-assist-in, .bh-assist-shimmer { animation: none; } .bh-assist-shimmer { color: rgba(255,255,255,.8); } }
`;

function AssistSheet() {
  const lastBot = useLastBot();
  const { sortedBots } = useHomeBotOrder({ enabled: false });
  // The bot picked here, else the saved assistant, else the last chat's bot
  // (preferences load after the first render), else the first bot on Home.
  const [picked, setBotSlug] = useState<string | null>(null);
  const botSlug = picked ?? assistantBot() ?? lastBot ?? sortedBots[0]?.slug ?? null;
  const { bot, isLoading: botLoading } = useBotBySlug(botSlug);
  const colors = useBotColors();
  const palette = getPalette(colors, bot?.color);
  const userId = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(userId);
  const streamActions = useChatStreamActions();
  const [picking, setPicking] = useState(false);

  const [state, dispatch] = useReducer(assistReducer, initialAssistState);

  // The same app stream the full chat uses, for this bot only: its turns,
  // tools, queue and reply text land in the shared stores.
  const streamBots = useMemo(() => (botSlug ? [botSlug] : []), [botSlug]);
  useUnifiedEventStream({ botIds: streamBots, userId: userId ?? "", enabled: Boolean(botSlug && userId) });
  const live = useAssistLive(botSlug, state.messageId);

  // The reply in the bot's voice. Forced on: the sheet exists to speak.
  const { voice: baseVoice } = botVoice(bot);
  const { effectiveVoiceId } = useChatVoiceControls(botSlug ?? "", baseVoice, botLoading);
  const voice = useStreamingVoice({
    enabled: Boolean(botSlug && effectiveVoiceId),
    voiceId: effectiveVoiceId,
    botId: botSlug ?? "",
  });
  const { prime } = voice;
  useEffect(() => prime(), [prime]);

  const micLevel = useMicLevel(state.question);
  const voiceLevel = useVoiceLevel(voice.getAnalyser);
  const speaking = state.phase === "speaking";
  const orbLevel = useCallback(() => (speaking ? voiceLevel() : micLevel()), [speaking, micLevel, voiceLevel]);

  // The window itself is the frosted sheet: keep the page see-through.
  useEffect(() => {
    const els = [document.documentElement, document.body];
    const before = els.map((el) => el.style.background);
    for (const el of els) el.style.background = "transparent";
    return () => els.forEach((el, i) => (el.style.background = before[i]));
  }, []);

  // Speech from the shell: the state so far, then each change.
  useEffect(() => {
    const apply = (d: { state?: string; text?: string | null; error?: string | null; code?: number | null; retried?: boolean; service?: string | null; earlyRestarts?: number }) => {
      // TASK-2951: which recognizer answered and why it failed (Android's error code), for the server log.
      if (d?.state === "error") assistSpeechNote({ error: d.error ?? null, code: d.code ?? null, retried: d.retried ?? null, service: d.service ?? null, earlyRestarts: d.earlyRestarts ?? null });
      if (d?.state === "final") assistSpeechNote({ heard: d.text?.length ?? 0, service: d.service ?? null });
      if (d?.state === "listening" && !d.text) dispatch({ type: "restart" });
      if (d?.state) dispatch({ type: "speech", state: d.state, text: d.text, error: d.error, at: Date.now() });
    };
    const off = onShellEvent("assistSpeech", apply);
    void shellCall<{ state?: string; text?: string | null; error?: string | null }>("assistState").then(apply).catch(() => {});
    return off;
  }, []);

  // The question, once heard, goes to the bot as an ordinary chat message.
  useEffect(() => {
    if (state.phase !== "sending") return;
    if (!bot || !userId) {
      if (botLoading) return;
      dispatch({ type: "sendFailed", message: botSlug ? "That assistant bot no longer exists." : "Pick an assistant bot in Settings › Phone app." });
      return;
    }
    void sendDirectMessage({
      recipient: { slug: bot.slug, name: bot.name, isAgent: isAgentBot(bot), color: bot.color, avatar: bot.avatar },
      body: state.question,
      userId,
      hasAttachments: false,
      viewerAuthor,
      injectUserPrefix: false,
      ttsMode: true,
      chatStream: streamActions,
    }).then((r) => dispatch(r.ok ? { type: "sent", messageId: r.messageId, queued: r.queued } : { type: "sendFailed", message: r.message }));
  }, [state.phase, state.question, bot, botLoading, botSlug, userId, viewerAuthor, streamActions]);

  // The reply's text, from this sheet's own stream (kept once the stream ends).
  const { getStreamsForBot } = useChatStream();
  const own = botSlug && state.askedAt ? getStreamsForBot(botSlug).filter((s) => s.startedAt >= state.askedAt - 1000) : [];
  // A queued question's reply comes over the app stream, not this request.
  const liveText = own[own.length - 1]?.content || live.replyText;
  const streaming = own.some((s) => s.status === "streaming" || s.status === "admitting") || live.ownTurnActive;
  const [kept, setKept] = useState({ at: 0, text: "" });
  if (liveText && (kept.at !== state.askedAt || kept.text !== liveText)) setKept({ at: state.askedAt, text: liveText });
  const reply = kept.at === state.askedAt ? kept.text : "";

  // Voice turns: speaking starts and ends with the server's turn.
  const spoke = useRef(false);
  useEffect(() => {
    if (voice.turnActive) {
      spoke.current = true;
      dispatch({ type: "voiceStart" });
    } else if (spoke.current) dispatch({ type: "voiceEnd" });
  }, [voice.turnActive]);

  // No voice to wait for (none set, it failed, or the app gave it to another
  // page): the text ending is the end.
  const voiceless = !effectiveVoiceId || voice.status === "error" || voice.lockRefused;
  useEffect(() => {
    if (voiceless && state.phase === "thinking" && reply && !streaming) dispatch({ type: "replyEnd" });
  }, [voiceless, state.phase, reply, streaming]);

  // A queued turn that finished without a voice starting: the text is the end.
  useEffect(() => {
    if (state.phase !== "thinking" || !live.ownTurnDone || voice.turnActive) return;
    const t = setTimeout(() => dispatch({ type: "replyEnd" }), 4000);
    return () => clearTimeout(t);
  }, [state.phase, live.ownTurnDone, voice.turnActive]);

  // Waiting in the bot's queue isn't a stalled reply: the clock starts once
  // the question's own turn can run.
  const waiting = state.phase === "thinking" && !live.queued;
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => dispatch({ type: "timeout" }), ASSIST_REPLY_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [waiting]);

  // Call sounds, minus "connected": Android's recognizer already chimes.
  const earcons = useMemo(() => createEarconPlayer((e) => e !== "connected" && playEarcon(e)), []);
  useEffect(() => {
    earcons.update(assistSnapshot(state.phase));
    if (state.phase === "error") playEarcon("failed");
  }, [earcons, state.phase]);
  useEffect(() => () => earcons.stop(), [earcons]);

  useEffect(() => {
    if (state.phase !== "done" || state.held || picking) return;
    const t = setTimeout(close, assistCloseDelayMs(reply, spoke.current));
    return () => clearTimeout(t);
  }, [state.phase, state.held, reply, picking]);

  const stop = useCallback(() => {
    voice.stop();
    stopAllPlayback();
    dispatch({ type: "stop" });
  }, [voice]);

  const again = useCallback(() => {
    voice.stop();
    stopAllPlayback();
    spoke.current = false;
    dispatch({ type: "restart" });
    listenAgain();
  }, [voice]);

  const pickBot = useCallback((slug: string) => {
    setPicking(false);
    if (slug === botSlug) return;
    try {
      globalThis.localStorage?.setItem(ASSISTANT_BOT_KEY, slug);
    } catch {
      // private mode: this sheet still switches
    }
    setBotSlug(slug);
    again();
  }, [botSlug, again]);

  const name = bot?.name ?? "Assistant";
  const busy = state.phase === "sending" || state.phase === "thinking" || state.phase === "speaking";
  const status = {
    listening: "Listening",
    sending: "Sending",
    thinking: live.queued ? "Queued" : live.tool && live.ownTurnActive ? "Working" : "Thinking",
    speaking: "Speaking",
    done: state.held ? "Stopped" : "Done",
    error: state.error ?? "Something went wrong.",
  }[state.phase];
  const accent = palette.accentColor;
  const liveLine = assistLiveLine(live, name);

  // The window fits the page: a bar that grows with the reply (the shell caps it).
  const topRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  useSheetHeight(topRef, bodyRef, innerRef);

  const iconButton = "flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.08] text-white/85 transition-colors active:bg-white/20";

  return (
    <main
      className="relative flex max-h-dvh flex-col overflow-hidden rounded-t-[22px] text-white"
      style={{
        background: `radial-gradient(90% 120% at 0% 0%, ${palette.hex}26 0%, transparent 55%)`,
        boxShadow: "inset 0 1px 0 rgba(255,255,255,0.14)",
      }}
      aria-live="polite"
    >
      <style>{SHEET_CSS}</style>
      <div ref={topRef} className="shrink-0">
        <div className="mx-auto mt-1.5 h-1 w-8 rounded-full bg-white/25" aria-hidden />
        <header className="flex items-center gap-2 px-3 pt-1.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center">
            <AssistOrb phase={state.phase} level={orbLevel} color={palette.hex} size={34} />
          </div>
          <button
            type="button"
            onClick={() => setPicking((p) => !p)}
            aria-expanded={picking}
            aria-label={`Assistant: ${name}. Switch bot`}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-xl px-1 text-left transition-colors active:bg-white/10"
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-body font-semibold leading-tight tracking-tight">{name}</span>
              <span
                className={`truncate text-caption font-semibold uppercase tracking-[0.14em] ${
                  state.phase === "error" ? "text-amber-200" : "text-white/55"
                }`}
              >
                {state.phase === "error" ? "Error" : status}
              </span>
            </span>
            <ChevronDown className={`h-4 w-4 shrink-0 text-white/55 transition-transform duration-300 ${picking ? "rotate-180" : ""}`} />
          </button>
          <button type="button" onClick={toCall} aria-label="Continue as a call" className={iconButton}>
            <Phone className="h-4 w-4" />
          </button>
          {busy ? (
            <button
              type="button"
              onClick={stop}
              aria-label="Stop"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-slate-900 transition-transform active:scale-95"
            >
              <Square className="h-4 w-4" fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              onClick={again}
              aria-label={state.phase === "listening" ? "Listening" : "Ask again"}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white transition-transform active:scale-95"
              style={{
                background: `radial-gradient(circle at 35% 30%, ${palette.avatarFrom}, ${palette.avatarTo})`,
                boxShadow: state.phase === "listening" ? `0 0 0 4px ${palette.hex}40` : undefined,
              }}
            >
              <Mic className="h-5 w-5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              voice.stop();
              stopAllPlayback();
              close();
            }}
            aria-label="Close"
            className={iconButton}
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        {picking ? (
          <div className="bh-assist-in mt-2 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none]">
            {sortedBots.map((b) => (
              <button
                key={b.slug}
                type="button"
                onClick={() => pickBot(b.slug)}
                className={`flex w-14 shrink-0 flex-col items-center gap-1 rounded-xl py-1.5 transition-colors ${
                  b.slug === botSlug ? "bg-white/15" : "active:bg-white/10"
                }`}
              >
                <BotAvatar avatar={b.avatar} palette={getPalette(colors, b.color)} size="md" />
                <span className="w-full truncate px-1 text-center text-caption text-white/80">{b.name}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <section ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1">
        <div ref={innerRef}>
          {state.question ? (
            <p key={state.askedAt || "live"} className="bh-assist-rise line-clamp-3 text-body font-semibold leading-snug text-white">
              {state.question}
            </p>
          ) : state.phase === "listening" ? (
            <p className="bh-assist-shimmer text-body font-semibold leading-snug">Ask {name} anything…</p>
          ) : null}

          {state.phase === "error" ? <p className="bh-assist-rise mt-1 text-body text-amber-200/90">{state.error}</p> : null}

          {state.phase === "thinking" && !reply ? (
            <p className="bh-assist-shimmer mt-1.5 text-body font-medium">{liveLine ?? `${name} is thinking…`}</p>
          ) : null}

          {reply ? (
            <div className="bh-assist-in mt-1.5 text-body leading-relaxed text-white/85" style={{ ["--tw-prose-links" as string]: accent }}>
              <CoreMarkdown content={reply} streaming={streaming} />
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}

/**
 * Asks the shell for a window just tall enough for the page: the top row plus
 * the body's content. The shell caps it (the body then scrolls); a browser
 * without the shell ignores it.
 */
function useSheetHeight(
  topRef: RefObject<HTMLDivElement | null>,
  bodyRef: RefObject<HTMLDivElement | null>,
  innerRef: RefObject<HTMLDivElement | null>,
) {
  useEffect(() => {
    const top = topRef.current;
    const body = bodyRef.current;
    const inner = innerRef.current;
    if (!top || !body || !inner || typeof ResizeObserver === "undefined") return;
    let sent = 0;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const cs = getComputedStyle(body);
      const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      const height = Math.ceil(top.getBoundingClientRect().height + inner.getBoundingClientRect().height + pad);
      if (Math.abs(height - sent) < 2) return;
      sent = height;
      void shellCall("assistResize", { height }).catch(() => {});
    };
    const ro = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(measure);
    });
    ro.observe(top);
    ro.observe(inner);
    return () => {
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [topRef, bodyRef, innerRef]);
}
