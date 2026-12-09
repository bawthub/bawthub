"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { PreferencesProvider } from "@/lib/preferences";
import { useBotBySlug, isAgentBot } from "@/lib/useBots";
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
import { sendDirectMessage } from "../../chat/directMessage/sendDirectMessage";
import { assistantBot } from "../NativeShellBridge";
import { onShellEvent, shellCall } from "../nativeShell";
import { createEarconPlayer, playEarcon } from "../earcons";
import {
  ASSIST_REPLY_TIMEOUT_MS,
  assistCloseDelayMs,
  assistReducer,
  assistSnapshot,
  initialAssistState,
} from "./assistFlow";

/**
 * TASK-2951: the phone's assistant button. The app shell opens this page in a
 * small sheet over whatever is on screen (AssistActivity). Android hears the
 * question (native speech recognition), this page sends the text to the
 * assistant bot, plays the reply in the bot's voice with the call sounds, and
 * closes the sheet. "Keep talking" continues as a full call in the app.
 *
 * Only the providers the sheet needs: no nav, no event stream, no call engine.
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

function AssistSheet() {
  const lastBot = useLastBot();
  const botSlug = assistantBot() ?? lastBot;
  const { bot, isLoading: botLoading } = useBotBySlug(botSlug);
  const userId = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(userId);
  const streamActions = useChatStreamActions();

  const [state, dispatch] = useReducer(assistReducer, initialAssistState);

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

  // The sheet's window is rounded, but WebView paints over its clip: leave the
  // page itself see-through and round the sheet here instead.
  useEffect(() => {
    const els = [document.documentElement, document.body];
    const before = els.map((el) => el.style.background);
    for (const el of els) el.style.background = "transparent";
    return () => els.forEach((el, i) => (el.style.background = before[i]));
  }, []);

  // Speech from the shell: the state so far, then each change.
  useEffect(() => {
    const apply = (d: { state?: string; text?: string | null; error?: string | null }) => {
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
    }).then((r) => dispatch(r.ok ? { type: "sent" } : { type: "sendFailed", message: r.message }));
  }, [state.phase, state.question, bot, botLoading, botSlug, userId, viewerAuthor, streamActions]);

  // The reply's text, from this sheet's own stream (kept once the stream ends).
  const { getStreamsForBot } = useChatStream();
  const live = botSlug && state.askedAt ? getStreamsForBot(botSlug).filter((s) => s.startedAt >= state.askedAt - 1000) : [];
  const liveText = live[live.length - 1]?.content ?? "";
  const streaming = live.some((s) => s.status === "streaming" || s.status === "admitting");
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

  // No voice to wait for (none set, or it failed): the text ending is the end.
  const voiceless = !effectiveVoiceId || voice.status === "error";
  useEffect(() => {
    if (voiceless && state.phase === "thinking" && reply && !streaming) dispatch({ type: "replyEnd" });
  }, [voiceless, state.phase, reply, streaming]);

  useEffect(() => {
    if (state.phase !== "thinking") return;
    const t = setTimeout(() => dispatch({ type: "timeout" }), ASSIST_REPLY_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [state.phase]);

  // Call sounds, minus "connected": Android's recognizer already chimes.
  const earcons = useMemo(() => createEarconPlayer((e) => e !== "connected" && playEarcon(e)), []);
  useEffect(() => {
    earcons.update(assistSnapshot(state.phase));
    if (state.phase === "error") playEarcon("failed");
  }, [earcons, state.phase]);
  useEffect(() => () => earcons.stop(), [earcons]);

  useEffect(() => {
    if (state.phase !== "done") return;
    const t = setTimeout(close, assistCloseDelayMs(reply, spoke.current));
    return () => clearTimeout(t);
  }, [state.phase, reply]);

  const status = {
    listening: "Listening…",
    sending: "Sending…",
    thinking: `${bot?.name ?? "The bot"} is thinking…`,
    speaking: `${bot?.name ?? "The bot"} is answering`,
    done: "Done",
    error: state.error ?? "Something went wrong.",
  }[state.phase];

  return (
    <main className="flex h-dvh flex-col gap-3 rounded-t-3xl bg-slate-900 px-5 pb-4 pt-3 text-white" aria-live="polite">
      <div className="mx-auto h-1 w-10 shrink-0 rounded-full bg-white/20" aria-hidden />
      <p className={state.phase === "error" ? "text-body text-amber-300" : "text-body text-white/70"}>{status}</p>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {state.question ? <p className="text-lg font-medium">{state.question}</p> : (
          <p className="text-lg text-white/40">{state.phase === "listening" ? "Ask your question" : ""}</p>
        )}
        {reply ? <p className="mt-3 whitespace-pre-wrap text-body text-white/85">{reply}</p> : null}
      </div>
      <div className="flex shrink-0 gap-3">
        {state.phase === "error" ? (
          <button type="button" className="min-h-11 flex-1 rounded-xl bg-white/10 px-4" onClick={() => {
            dispatch({ type: "restart" });
            listenAgain();
          }}>Try again</button>
        ) : null}
        <button type="button" className="min-h-11 flex-1 rounded-xl bg-cyan-500/20 px-4 text-cyan-100" onClick={toCall}>
          Keep talking
        </button>
        <button type="button" className="min-h-11 rounded-xl bg-white/10 px-4" onClick={close}>Close</button>
      </div>
    </main>
  );
}
