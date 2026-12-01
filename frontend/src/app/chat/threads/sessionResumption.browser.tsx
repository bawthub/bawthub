// Isolated real MessageList + HTTP/SSE replay. No backend requests or DB writes.
// On a Vite dev page: mountSessionResumptionFixture(); run(); inspect(); cleanup().
import React, { useRef } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { VoiceCallProvider } from "../../VoiceCallContext";
import MessageList from "../MessageList";
import { ChatStreamProvider, useChatStream } from "../stream/ChatStreamContext";
import { useChatStore } from "../useChatStore";
import { normalizeHistoryPayload } from "../history/normalize";
import { deduplicateMessages } from "../history/messageMerge";
import { normalizeMessageAuthor } from "../messageAuthor";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { setCurrentDisplayedThread } from "./currentDisplayedThread";

const noop = () => {};
const frames = async () => { for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame); };
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function mountSessionResumptionFixture() {
  const bot = `resumption-fixture-${crypto.randomUUID()}`;
  const prompt = crypto.randomUUID();
  const receipt = { turn_id: crypto.randomUUID(), session_id: "earlier-a", previous_session_id: "recent-b",
    accepted_at: 1793550000, session_started_at: 1793000000,
    title: "Earlier investigation — a deliberately long title that wraps safely in narrow and split chat panes" };
  const record = { id: prompt, role: "user", content: "Continue the earlier investigation", timestamp: receipt.accepted_at };
  const event = { _type: "session_resumed", bot_id: bot, user_id: "fixture", session_id: receipt.session_id,
    turn_id: receipt.turn_id, trigger_message_id: prompt, session_resumption: receipt, ts: receipt.accepted_at };
  const author = normalizeMessageAuthor({ entity_type: "user", entity_id: "fixture", display_name: "Fixture person", status: "canonical" });
  const botAuthor = normalizeMessageAuthor({ entity_type: "bot", entity_id: bot, display_name: "Fixture bot", status: "canonical" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const originalFetch = window.fetch;
  let streamBody: ReadableStreamDefaultController<Uint8Array> | undefined;
  let api!: ReturnType<typeof useChatStream>;
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname === "/api/chat" && init?.method === "POST") return new Response(new ReadableStream<Uint8Array>({
      start(controller) { streamBody = controller; },
    }), { headers: { "content-type": "text/event-stream" } });
    // This standalone fixture never lets a provider/history request escape.
    return Response.json({ bots: [], messages: [], has_more: false });
  };
  const host = document.createElement("section");
  host.dataset.resumptionFixture = "";
  host.style.cssText = "height:100dvh;width:100%;display:flex;flex-direction:column;background:#0f172a;--app-content-top-inset:0px;--app-right-panel-width:0px;--app-chat-right-gutter:0px";
  document.body.append(host);
  const root = createRoot(host);
  const normalized = () => normalizeHistoryPayload([{ ...record, author: { entity_type: "user", entity_id: "fixture", display_name: "Fixture person", status: "canonical" }, session_resumption: receipt }]).messages;
  const replace = (rows: ReturnType<typeof normalized>) => flushSync(() => useChatStore.getState().setMessages(bot, rows));
  setCurrentDisplayedThread(bot, null);
  useChatStore.getState().setMessages(bot, normalizeHistoryPayload([record]).messages);
  function Timeline() {
    const messages = useChatStore(state => state.getBotState(bot).messages);
    const chatStream = useChatStream();
    api = chatStream;
    const scrollContainerRef = useRef<HTMLDivElement>(null), messagesEndRef = useRef<HTMLDivElement>(null);
    return <MessageList messages={messages} activityForMessage={{}} selectedBotPendingTurns={new Map()}
      hasMore={false} oldestTimestamp={null} isStreaming={false} isLoading={false} isLoadingHistory={false}
      isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
      activeStreamingMessageId={null} lastAnimation={null} selectedBot={bot} selectedBotAuthor={botAuthor}
      selectedUser="fixture" colorMap={{}} isAgentBot messageBottomInset={0}
      scrollContainerRef={scrollContainerRef} messagesEndRef={messagesEndRef} chatStream={chatStream}
      handleScroll={noop} restoreLockedAnchor={noop} handleUserScrollIntent={noop} loadOlderMessages={noop}
      handleDeleteMessage={noop} handleAbortTurn={noop} handleAbortAgent={noop} setIsStreaming={noop}
      setIsLoading={noop} openLightbox={noop} sessionId={null} commitChangedFiles={async () => {}} />;
  }
  flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><VoiceCallProvider><ChatStreamProvider><Timeline /></ChatStreamProvider></VoiceCallProvider></QueryClientProvider></MemoryRouter>));
  const inspect = () => ({
    markers: host.querySelectorAll("[data-session-resumption]").length,
    text: host.innerText,
    rowIds: [...host.querySelectorAll<HTMLElement>("[data-msg-id]")].map(el => el.dataset.msgId),
    horizontalOverflow: host.scrollWidth > host.clientWidth + 1,
    width: host.clientWidth,
  });
  return {
    inspect,
    width(px: number) { host.style.width = `${px}px`; },
    async run() {
      await frames();
      check(inspect().markers === 0, "navigation/optimistic prompt added a marker");
      setCurrentDisplayedThread(bot, "unrelated-viewed-thread");
      flushSync(() => dispatchUnifiedEvent(JSON.stringify(event), "fixture"));
      check(inspect().markers === 0, "wrong-thread projection added marker");
      setCurrentDisplayedThread(bot, null);
      flushSync(() => dispatchUnifiedEvent(JSON.stringify(event), "fixture"));
      await frames();
      check(inspect().markers === 1, "metadata-only SSE did not rerender memoized prompt");
      const anchor = host.querySelector(`[data-msg-id="${prompt}"]`);
      flushSync(() => dispatchUnifiedEvent(JSON.stringify(event), "fixture"));
      check(host.querySelector(`[data-msg-id="${prompt}"]`) === anchor, "replay remounted the virtual row");
      const request = api.startStream({ botId: bot, userId: "fixture", isAgentBot: true,
        userMessage: { ...record, timestamp: String(record.timestamp), role: "user", author } });
      await frames();
      check(streamBody, "mock HTTP stream did not open");
      streamBody.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ ...event, _type: undefined, object: "chat.completion.session_resumed" })}\n\ndata: ${JSON.stringify({ choices: [{ delta: { content: "Streaming reply" } }] })}\n\n`));
      await frames();
      check(inspect().markers === 1, "HTTP/streaming duplicated or hid marker");
      streamBody.close(); streamBody = undefined;
      await request;
      // Simulate a fresh scoped reload, then overlapping older/newer pages.
      replace([]); replace(normalized()); await frames();
      check(inspect().markers === 1, "scoped history reload lost the marker");
      for (const direction of ["older", "newer"] as const) {
        const current = useChatStore.getState().getBotState(bot).messages;
        const page = normalizeHistoryPayload([{ id: `${direction}-prompt`, role: "user", content: "Same-session continuation",
          timestamp: receipt.accepted_at + (direction === "older" ? -1 : 1),
          author: { entity_type: "user", entity_id: "fixture", display_name: "Fixture person", status: "canonical" } }]).messages;
        replace(deduplicateMessages(direction === "older" ? [...page, ...normalized(), ...current] : [...current, ...normalized(), ...page]));
        await frames();
        check(inspect().markers === 1, `${direction} pagination lost/duplicated marker`);
      }
      check(!inspect().horizontalOverflow, "timeline overflowed its pane");
      return inspect();
    },
    cleanup() {
      try { streamBody?.close(); } catch { /* already closed */ }
      flushSync(() => root.unmount()); host.remove(); client.clear(); window.fetch = originalFetch;
      setCurrentDisplayedThread(bot, null);
      useChatStore.setState(state => { const bots = { ...state.bots }; delete bots[bot]; return { bots }; });
    },
  };
}
