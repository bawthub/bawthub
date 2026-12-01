import React from "react";
import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActiveStream } from "./stream/streamTypes";

// The compact transcript (quick reply, avatar) under a freeze (TASK-1233): a
// refused send shows only chat's plain notice, never the raw refusal as a
// red error bubble.

let streams: Record<string, ActiveStream> = {};
mock.module("./stream/ChatStreamContext", { namedExports: { useChatStream: () => ({ streams }) } });
// SSR reads a zustand store's initial snapshot, so drive the selector directly.
let partials: Record<string, string> = {};
const storeState = () => ({ bots: { "gate-bot": { messages: [], partialResponseByUserMsgId: partials } } });
mock.module("./useChatStore", {
  namedExports: {
    useChatStore: Object.assign(
      (selector: (s: ReturnType<typeof storeState>) => unknown) => selector(storeState()),
      { getState: () => ({ upsertMessage() {} }) },
    ),
  },
});

let BubbleTranscript: typeof import("./BubbleTranscript").default;
before(async () => { ({ default: BubbleTranscript } = await import("./BubbleTranscript")); });

const PALETTE = { bg: "#123456", text: "#ffffff" } as unknown as Parameters<typeof BubbleTranscript>[0]["palette"];

function erroredStream(error: string): ActiveStream {
  return {
    botId: "gate-bot",
    status: "error",
    error,
    warnings: [],
    content: "",
    startedAt: 1,
    userMessageId: "u1",
    assistantMessageId: "a1",
    userMessage: { id: "u1", role: "user", content: "hello", timestamp: "2026-10-26T12:00:00Z" },
    assistantMessage: { id: "a1", role: "assistant", content: "", timestamp: "2026-10-26T12:00:01Z" },
  } as unknown as ActiveStream;
}

const render = () => renderToStaticMarkup(<BubbleTranscript botSlug="gate-bot" selectedUser="user-1" palette={PALETTE} />);

test("a freeze refusal never paints the raw error bubble; other stream errors still do", () => {
  streams = { s1: erroredStream("system_frozen: deploy window (until 2026-10-26T12:05:00+00:00)") };
  const frozen = render();
  assert.doesNotMatch(frozen, /system_frozen/);
  assert.doesNotMatch(frozen, /rose-/);

  streams = { s1: erroredStream("HTTP 500: Internal Server Error") };
  const failed = render();
  assert.match(failed, /HTTP 500: Internal Server Error/);
  assert.match(failed, /rose-/);
});

// TASK-1546 (Loopy r1): a live chunk ending in a closing-looking fence must not
// make an html-card runnable before a newline or authoritative completion.
const CARD = "```html-card title=\"Demo\"\n<p>hi</p>\n```";

function liveStream(status: "streaming" | "done", content: string): ActiveStream {
  return { ...erroredStream(""), status, error: undefined, content } as unknown as ActiveStream;
}

test("a streaming card fence stays Receiving at EOF and turns Ready on completion", () => {
  streams = { s1: liveStream("streaming", CARD) };
  assert.match(render(), /data-html-card="receiving"/);

  streams = { s1: liveStream("done", CARD) };
  assert.match(render(), /data-html-card="ready"/);
});

test("an SSE partial with no local stream is treated as live", () => {
  streams = {};
  partials = { u9: CARD };
  try {
    assert.match(render(), /data-html-card="receiving"/);
  } finally {
    partials = {};
  }
});
