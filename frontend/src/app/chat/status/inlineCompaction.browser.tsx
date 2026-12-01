// Mounted timeline fixture; the browser runner blocks API traffic.
import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MessageList from "../MessageList";
import { canonicalMessageAuthor } from "../messageAuthor";
import { ChatStreamProvider, useChatStream } from "../stream/ChatStreamContext";
import { useChatStore } from "../useChatStore";
import { handleTurnStart } from "../commitServerOriginatedTurn";
import { handleUpstreamStatus } from "../unifiedUpstreamStatusHandler";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { useChatScrollLock } from "../viewport/useChatScrollLock";
import { PreferencesProvider } from "@/lib/preferences";
import { VoiceCallProvider } from "@/app/VoiceCallContext";
import type { TurnCompleteEvent, UpstreamPhase } from "../unifiedEventTypes";

const noop = () => {};
const session = "fixture-conversation";
const history = Array.from({ length: 25 }, (_, index) => ({ id: `fixture-row-${index}`,
  role: (index % 2 ? "user" : "assistant") as "user" | "assistant", timestamp: 100 + index,
  content: `Earlier chat message ${index + 1}.`, animate: false }));

function Pane({ bot, id }: { bot: string; id: string }) {
  const [thread, setThread] = useState(session);
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = useChatStore((s) => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: false });
  return <section data-fixture-pane={id} className="flex h-full min-w-0 flex-1 flex-col border border-white/10">
    <button className="px-4 py-3 text-left" onClick={() => setThread((value) => value === session ? "other-thread" : session)}>
      {id === "primary" ? "Compaction fixture · reasoning hidden" : "Neighbor conversation"}
    </button>
    <MessageList messages={messages} activityForMessage={{}} selectedBotPendingTurns={new Map()}
      hasMore={false} oldestTimestamp={null} isStreaming={false} isLoading={false} isLoadingHistory={false}
      isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
      activeStreamingMessageId={null} lastAnimation={null} selectedBot={bot} selectedBotAuthor={canonicalMessageAuthor("bot", bot)}
      selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
      scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
      handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
      handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
      handleAbortTurn={noop} handleAbortAgent={noop} setIsStreaming={noop} setIsLoading={noop}
      openLightbox={noop} sessionId={thread} commitChangedFiles={async () => {}} />
  </section>;
}

export function mountInlineCompactionFixture(split: boolean) {
  const bot = `fixture-${crypto.randomUUID()}`;
  const neighbor = `${bot}-neighbor`;
  const host = document.createElement("div");
  host.className = "flex h-dvh w-full bg-slate-950 text-white";
  document.body.replaceChildren(host);
  useChatStore.getState().setMessages(bot, history);
  useChatStore.getState().setMessages(neighbor, history);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  flushSync(() => createRoot(host).render(<QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider>
    <ChatStreamProvider><Pane bot={bot} id="primary" />{split && <Pane bot={neighbor} id="neighbor" />}</ChatStreamProvider>
  </VoiceCallProvider></PreferencesProvider></QueryClientProvider>));
  const turnId = `${bot}-turn`;
  const prompt = `${bot}-prompt`;
  const userId = "fixture-user";
  const assistant = `${bot}-answer`;
  return {
    start: () => flushSync(() => handleTurnStart({ _type: "turn_start", bot_id: bot, turn_id: turnId, session_id: session,
      trigger_message_id: prompt, assistant_message_id: assistant, user_id: userId, role: "user", content: "/compact", ts: 200 })),
    phase: (phase: UpstreamPhase, ts: number) => flushSync(() => handleUpstreamStatus({ _type: "upstream_status", bot_id: bot,
      turn_id: turnId, user_id: userId, trigger_message_id: prompt, phase, state: phase, text: "", ts })),
    finish: (outcome?: "success" | "failed", status: TurnCompleteEvent["status"] = "completed") => flushSync(() => handleTurnComplete({
      _type: "turn_complete", bot_id: bot, turn_id: turnId, session_id: session, assistant_message_id: assistant,
      user_id: userId, status, ts: 299, response_text: "Existing final reply remains in the timeline.",
      token_usage: { input_tokens: 1, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0,
        context_action: "compact", ...{ context_action_outcome: outcome } },
    })),
  };
}
