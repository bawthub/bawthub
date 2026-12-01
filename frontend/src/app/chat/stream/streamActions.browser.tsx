// TASK-1339 regression: content flushes must not re-render action-only stream
// consumers or memoized children handed stable callbacks. Real
// ChatStreamProvider; only the HTTP response is held in memory.
// On dev: (await import('/src/app/chat/stream/streamActions.browser.tsx'))
//   .runStreamActionsBrowserTest()
import React, { memo, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ChatStreamProvider, useChatStream, useChatStreamActions, type ChatStreamActions } from "./ChatStreamContext";
import { useLatestCallback } from "../useLatestCallback";
import { AnchorModeProvider, useAnchorMode } from "../AnchorContext";
import { VoiceCallProvider } from "../../VoiceCallContext";

export async function runStreamActionsBrowserTest(): Promise<boolean> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const originalFetch = globalThis.fetch;
  const botId = `actions-test-${crypto.randomUUID()}`;
  const userMessageId = crypto.randomUUID();
  const renders = { actions: 0, full: 0, memoChild: 0, anchorChild: 0 };
  const actionIdentities = new Set<ChatStreamActions>();
  let api: ReturnType<typeof useChatStream> | undefined;
  let actions: ChatStreamActions | undefined;
  let latestCallback: (() => number) | undefined;
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;

  function ActionsConsumer() {
    const value = useChatStreamActions();
    renders.actions += 1;
    actionIdentities.add(value);
    useLayoutEffect(() => { actions = value; });
    return null;
  }

  const MemoChild = memo(function MemoChild({ onEvent }: { onEvent: () => number }) {
    renders.memoChild += 1;
    useLayoutEffect(() => { latestCallback = onEvent; });
    return null;
  });

  const AnchorChild = memo(function AnchorChild() {
    useAnchorMode();
    renders.anchorChild += 1;
    return null;
  });

  // Re-renders on every flush, like ChatUI: its handler closes over stream content.
  function FullConsumer() {
    const stream = useChatStream();
    renders.full += 1;
    useLayoutEffect(() => { api = stream; });
    const contentLength = stream.streams[userMessageId]?.content.length ?? 0;
    const onEvent = useLatestCallback(() => contentLength);
    return (
      <AnchorModeProvider anchorMode={false}>
        <MemoChild onEvent={onEvent} />
        <AnchorChild />
      </AnchorModeProvider>
    );
  }

  globalThis.fetch = async (input) => {
    if (String(input) === "/api/chat") {
      const stream = new ReadableStream<Uint8Array>({ start(controller) { body = controller; } });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return new Response(JSON.stringify({ bots: [] }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  };
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const send = (text: string) => body!.enqueue(new TextEncoder().encode(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
  ));

  try {
    flushSync(() => root.render(
      <VoiceCallProvider><ChatStreamProvider><ActionsConsumer /><FullConsumer /></ChatStreamProvider></VoiceCallProvider>,
    ));
    const before = { ...renders };
    const request = actions!.startStream({
      botId, userId: "test-user", isAgentBot: true,
      userMessage: { id: userMessageId, role: "user", content: "go", timestamp: new Date().toISOString() },
    });
    for (let i = 0; i < 20 && !body; i++) await sleep(10);
    if (!body) throw new Error("stream request never started");
    const chunks = ["one ", "two ", "three ", "four ", "five"];
    for (const chunk of chunks) { send(chunk); await sleep(40); } // separate rAF flushes
    const expected = chunks.join("");
    for (let i = 0; i < 20 && api!.streams[userMessageId]?.content !== expected; i++) await sleep(20);

    if (api!.streams[userMessageId]?.content !== expected) throw new Error("fixture stream never flushed");
    const fullRenders = renders.full - before.full;
    if (fullRenders < 3) throw new Error(`expected per-flush renders of the full consumer, saw ${fullRenders}`);
    if (renders.actions !== before.actions) {
      throw new Error(`action-only consumer re-rendered ${renders.actions - before.actions}x across flushes`);
    }
    if (actionIdentities.size !== 1) throw new Error("stream actions changed identity");
    const committed = actions!.getStreamsForBot(botId);
    if (committed.length !== 1 || committed[0].content !== expected) {
      throw new Error(`getStreamsForBot missed the committed stream: ${JSON.stringify(committed)}`);
    }
    if (renders.memoChild !== before.memoChild) {
      throw new Error(`memo child with a useLatestCallback prop re-rendered ${renders.memoChild - before.memoChild}x`);
    }
    if (latestCallback!() !== expected.length) throw new Error("useLatestCallback ran a stale implementation");
    if (renders.anchorChild !== before.anchorChild) throw new Error("AnchorModeProvider value changed identity");

    body!.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
    body!.close();
    body = undefined;
    await request;
    return true;
  } finally {
    try { body?.close(); } catch { /* already closed */ }
    globalThis.fetch = originalFetch;
    flushSync(() => root.unmount());
    host.remove();
  }
}
