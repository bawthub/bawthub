// Mounted timeline check: two compactions keep their place in one reply, live
// and after it is saved. Real event handlers; the runner blocks API traffic.
import React, { useRef } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MessageList from "../MessageList";
import { canonicalMessageAuthor } from "../messageAuthor";
import type { TurnCompaction } from "../messageTypes";
import { ChatStreamProvider, useChatStream } from "../stream/ChatStreamContext";
import { useChatStore } from "../useChatStore";
import { handleTurnStart } from "../commitServerOriginatedTurn";
import { handleUpstreamStatus } from "../unifiedUpstreamStatusHandler";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { useChatScrollLock } from "../viewport/useChatScrollLock";
import { PreferencesProvider } from "@/lib/preferences";
import { VoiceCallProvider } from "@/app/VoiceCallContext";
import type { UpstreamPhase } from "../unifiedEventTypes";
import type { ToolActivityCall } from "../activity/agentActivity";

const noop = () => {};
const TEXT = ["I read the first half of the logs.", "The second half shows the same pattern.", "Both halves agree, so the fix is one line."];
const REPLY = TEXT.join("\n\n");
const FIRST = TEXT[0].length + 2;
const SECOND = FIRST + TEXT[1].length + 2;
const START = 1_780_000_000;

function Pane({ bot, prompt, live }: { bot: string; prompt: string; live: boolean }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = useChatStore((s) => s.bots[bot].messages);
  const activity = useChatStore((s) => s.bots[bot].activityByMessageId);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: live });
  return <div style={{ height: "100%", display: "flex", flexDirection: "column", position: "relative" }}>
    <MessageList messages={messages} activityForMessage={activity}
      selectedBotPendingTurns={live ? new Map([["turn", prompt]]) : new Map()}
      hasMore={false} oldestTimestamp={null} isStreaming={live} isLoading={false} isLoadingHistory={false}
      isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
      activeStreamingMessageId={live ? prompt : null} selectedBot={bot} selectedBotAuthor={canonicalMessageAuthor("bot", bot)}
      selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
      scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
      handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
      handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
      handleAbortTurn={noop} handleAbortAgent={noop} setIsStreaming={noop} setIsLoading={noop}
      openLightbox={noop} sessionId={null} />
  </div>;
}

/** Stage by stage, so a person can also step through it for screenshots. */
export function mountCompactionMarkers() {
  const bot = `compaction-fixture-${crypto.randomUUID()}`;
  const [turnId, prompt, assistant] = ["turn", "prompt", "answer"].map((name) => `${bot}-${name}`);
  const base = { bot_id: bot, turn_id: turnId, user_id: "fixture-user" };
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;";
  document.body.append(host);
  const store = useChatStore.getState();
  store.setMessages(bot, []);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  const render = (live: boolean) => flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider>
    <VoiceCallProvider><ChatStreamProvider><Pane bot={bot} prompt={prompt} live={live} /></ChatStreamProvider></VoiceCallProvider>
  </PreferencesProvider></QueryClientProvider></MemoryRouter>));
  const compaction = (at: number, text_offset: number, outcome: TurnCompaction["outcome"]): TurnCompaction =>
    ({ started_at: START + at, ended_at: outcome ? START + at + 5 : null, outcome, text_offset });
  const phase = (value: UpstreamPhase, at: number, compactions: TurnCompaction[]) => flushSync(() => handleUpstreamStatus({
    _type: "upstream_status", ...base, trigger_message_id: prompt, phase: value, state: value, text: "", ts: START + at, compactions }));
  const tool: ToolActivityCall = { key: "tool-1", turnId, messageId: prompt, createdAt: new Date((START + 5) * 1000).toISOString(),
    index: 0, iteration: 1, name: "Bash", arguments: { command: "grep -c error app.log", description: "Count the errors" },
    result: "12", status: "completed", textOffset: FIRST };
  const stages = {
    start: () => {
      flushSync(() => handleTurnStart({ _type: "turn_start", ...base, session_id: null, trigger_message_id: prompt,
        assistant_message_id: assistant, role: "user", content: "Check both halves of the logs.", ts: START }));
      render(true);
      flushSync(() => { store.setPartialResponse(bot, prompt, REPLY.slice(0, FIRST)); store.mergeActivity(bot, { [prompt]: [tool] }); });
    },
    firstRunning: () => phase("compacting", 10, [compaction(10, FIRST, null)]),
    firstDone: () => {
      phase("waiting_model", 15, [compaction(10, FIRST, "success")]);
      flushSync(() => store.setPartialResponse(bot, prompt, REPLY.slice(0, SECOND)));
    },
    secondRunning: () => phase("compacting", 30, [compaction(10, FIRST, "success"), compaction(30, SECOND, null)]),
    secondDone: () => {
      phase("streaming", 35, [compaction(10, FIRST, "success"), compaction(30, SECOND, "success")]);
      flushSync(() => store.setPartialResponse(bot, prompt, REPLY));
    },
    saved: () => {
      flushSync(() => handleTurnComplete({ _type: "turn_complete", ...base, session_id: null, assistant_message_id: assistant,
        status: "completed", ts: START + 60, response_text: REPLY,
        token_usage: { input_tokens: 1, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0,
          context_action: "compact", context_action_outcome: "success",
          compactions: [compaction(10, FIRST, "success"), compaction(30, SECOND, "success")] } }));
      flushSync(() => store.clearPartialResponse(bot, prompt));
      render(false);
    },
  };
  /** Markers, tool and text in the order they are drawn, top to bottom. */
  const order = () => [...host.querySelectorAll<HTMLElement>("[data-compaction-state], [data-turn-work], [data-assistant-bubble]")]
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
    .map((el) => el.dataset.compactionState ?? (el.hasAttribute("data-turn-work") ? "tool" : `text${TEXT.findIndex((t) => el.textContent?.includes(t))}`))
    .join(" ");
  return { stages, order, unmount: () => { flushSync(() => root.unmount()); client.clear(); host.remove(); } };
}

export async function verifyCompactionMarkers() {
  const { stages, order, unmount } = mountCompactionMarkers();
  // The live reply repaints its text every 150 ms.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
  const expected: Record<keyof typeof stages, string> = {
    start: "text0 tool",
    firstRunning: "text0 tool compacting",
    firstDone: "text0 tool success text1",
    secondRunning: "text0 tool success text1 compacting",
    secondDone: "text0 tool success text1 success text2",
    saved: "text0 tool success text1 success text2",
  };
  const checks: Record<string, boolean> = {};
  for (const stage of Object.keys(expected) as (keyof typeof stages)[]) {
    stages[stage]();
    await settle();
    const seen = order();
    checks[seen === expected[stage] ? stage : `${stage}: drew "${seen}"`] = seen === expected[stage];
  }
  unmount();
  return { ok: Object.values(checks).every(Boolean), checks };
}
