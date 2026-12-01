// Real ChatStreamProvider regression, with only the HTTP response held in memory.
// On dev: (await import('/src/app/chat/stream/clearAdmitting.browser.tsx'))
//   .runClearAdmittingBrowserTest()
import React, { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ChatStreamProvider, useChatStream } from "./ChatStreamContext";
import { VoiceCallProvider } from "../../VoiceCallContext";

export async function runClearAdmittingBrowserTest(): Promise<boolean> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const originalFetch = globalThis.fetch;
  const botId = `admission-test-${crypto.randomUUID()}`;
  const userMessageId = crypto.randomUUID();
  let api: ReturnType<typeof useChatStream> | undefined;
  let releaseRequest: ((response: Response) => void) | undefined;
  let request!: Promise<void>;
  let responseBody: ReadableStreamDefaultController<Uint8Array> | undefined;

  function Fixture() {
    const stream = useChatStream();
    useLayoutEffect(() => { api = stream; });
    return null;
  }

  globalThis.fetch = async (input) => {
    if (String(input) === "/api/chat") {
      return await new Promise<Response>((resolve) => { releaseRequest = resolve; });
    }
    // No external requests or bot calls from the provider's reconciliation effect.
    return new Response(JSON.stringify({ bots: [] }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  };

  try {
    flushSync(() => root.render(<VoiceCallProvider><ChatStreamProvider><Fixture /></ChatStreamProvider></VoiceCallProvider>));
    flushSync(() => {
      request = api!.startStream({
        botId, userId: "test-user", isAgentBot: true,
        userMessage: { id: userMessageId, role: "user", content: "go", timestamp: new Date().toISOString() },
      });
    });
    if (api!.streams[userMessageId]?.status !== "admitting") throw new Error("send did not enter admission");

    // An older project's history refresh completes after this request began.
    flushSync(() => api!.clearStream(botId));
    if (api!.streams[userMessageId]?.status !== "admitting") throw new Error("bot-scoped clearStream dropped admitting send");
    flushSync(() => api!.clearStream());
    if (api!.streams[userMessageId]?.status !== "admitting") throw new Error("global clearStream dropped admitting send");

    const assistantMessageId = api!.streams[userMessageId].assistantMessageId;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        responseBody = controller;
        controller.enqueue(new TextEncoder().encode(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "reply arrived" } }] })}\n\n`,
        ));
      },
    });
    releaseRequest!(new Response(body, {
      status: 200, headers: { "content-type": "text/event-stream" },
    }));
    await request;
    for (let i = 0; i < 20; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      if (api!.streams[userMessageId]?.content === "reply arrived") break;
    }
    const retained = api!.streams[userMessageId];
    if (retained?.status !== "streaming" || retained.content !== "reply arrived" ||
        retained.assistantMessageId !== assistantMessageId) {
      throw new Error(`admitted reply lost after cleanup: ${JSON.stringify(retained)}`);
    }
    return true;
  } finally {
    responseBody?.close();
    globalThis.fetch = originalFetch;
    flushSync(() => root.unmount());
    host.remove();
  }
}
