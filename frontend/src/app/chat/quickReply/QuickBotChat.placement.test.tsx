import React from "react";
import assert from "node:assert/strict";
import { after, afterEach, before, mock, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { derivePalette } from "@/lib/botColorUtils";
import { composeQuickTranscript } from "./quickTranscript";
import { observeHeight } from "@/lib/ui/useObservedHeight";

// TASK-1540 (Loopy r1/r2): Quick reply must place itself by its rendered
// height, not a fixed 540px guess. On a 390×720 phone the guess rules out
// "below" and the clamped fallback covers the board card it opened from.

let observedHeight: number | null = null;
mock.module("@/lib/ui/useObservedHeight", {
  namedExports: { useObservedHeight: () => observedHeight, observeHeight },
});
const placements: { width: number; height: number }[] = [];
mock.module("@/lib/ui/placeBesideAnchor", {
  namedExports: {
    placeBesideAnchor: (_anchor: unknown, size: { width: number; height: number }) => {
      placements.push(size);
      return { left: 12, top: 177, originX: 0, originY: -14, side: "below" };
    },
  },
});
let streams: Record<string, unknown> = {};
mock.module("../stream/ChatStreamContext", {
  namedExports: {
    useChatStream: () => ({ streams }),
  },
});
mock.module("../stream/chatStreamActions", {
  namedExports: { useChatStreamActions: () => ({ startStream: async () => {} }) },
});

// The rail's lifecycle sources (TASK-1742), controlled per test.
let busyIds = new Set<string>();
mock.module("../stream/useStreamingBotIds", {
  namedExports: { useStreamingBotIds: () => busyIds },
});
let liveTurn = { content: "", model: null, isStreaming: false, hasStream: false };
mock.module("../useMessageStreamState", {
  namedExports: { useActiveBotStream: () => liveTurn },
});

let QuickBotChat: typeof import("./QuickBotChat").QuickBotChat;
let isQuickChatOutsidePointer: typeof import("./QuickBotChat").isQuickChatOutsidePointer;
before(async () => {
  ({ QuickBotChat, isQuickChatOutsidePointer } = await import("./QuickBotChat"));
  // The formatter loads on demand in the app; these tests are about what it renders.
  await (await import("@/lib/LazyMarkdown")).LazyRichMarkdown.load();
});

const g = globalThis as { window?: unknown };
afterEach(() => { delete g.window; placements.length = 0; observedHeight = null; });

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
// Rendered queries leave garbage-collection timers that would hold the process open.
after(() => queryClient.clear());

function render() {
  g.window = { innerWidth: 390, innerHeight: 720 };
  const bot = { slug: "bot_a", name: "Bot A", avatar: "🤖", color: "sky" } as unknown as Parameters<typeof QuickBotChat>[0]["bot"];
  const palette = derivePalette("#38bdf8");
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <QuickBotChat bot={bot} palette={palette} anchor={{ left: 16, top: 115, width: 136, height: 48 }} selectedUser="u1"
      onClose={() => {}} onOpenFullChat={() => {}} onOpenBotEditor={() => {}} />
    </QueryClientProvider>,
  );
}

test("Quick reply places itself by its measured height", () => {
  observedHeight = 526.5;
  render();
  assert.deepEqual(placements.at(-1), { width: 366, height: 526.5 });
});

test("before the first layout it places by the 540px estimate", () => {
  render();
  assert.deepEqual(placements.at(-1), { width: 366, height: 540 });
});

test("observeHeight reports the height now, on every resize, and disconnects", () => {
  const el = { offsetHeight: 540 } as HTMLElement;
  const seen: number[] = [];
  let fire = () => {};
  let disconnected = false;
  class FakeObserver {
    constructor(cb: () => void) { fire = cb; }
    observe(target: Element) { assert.ok(target === el); }
    disconnect() { disconnected = true; }
  }
  const stop = observeHeight(el, (h) => seen.push(h), FakeObserver);
  (el as { offsetHeight: number }).offsetHeight = 526.5;
  fire();
  stop();
  assert.deepEqual(seen, [540, 526.5]);
  assert.ok(disconnected);
});

// TASK-1546 (Loopy r1): Quick reply composes live stream content; a chunk that
// ends in a closing-looking card fence must stay Receiving until completion.
const CARD = "```html-card title=\"Demo\"\n<p>hi</p>\n```";
function cardStream(status: "streaming" | "done") {
  return {
    s1: {
      botId: "bot_a", status, warnings: [], content: CARD, startedAt: 1,
      userMessageId: "u1", assistantMessageId: "a1", pendingActivity: {},
      userMessage: { id: "u1", role: "user", content: "hi", timestamp: "2026-11-03T12:00:00Z" },
      assistantMessage: { id: "a1", role: "assistant", content: "", timestamp: "2026-11-03T12:00:01Z" },
    },
  };
}

test("a streaming card in Quick reply is Receiving, then Ready when the stream completes", () => {
  try {
    streams = cardStream("streaming");
    assert.match(render(), /data-html-card="receiving"/);
    streams = cardStream("done");
    assert.match(render(), /data-html-card="ready"/);
  } finally {
    streams = {};
  }
});

// TASK-1546 (Loopy r1): the full-screen card is portaled to <body>; pressing
// its Run/Stop/Close must not count as an outside click that closes the chat.
test("pointerdown in a full-screen card overlay does not dismiss Quick reply", () => {
  const panel = { contains: () => false } as unknown as Node;
  const at = (match: string | null) =>
    ({ closest: (sel: string) => (match && sel === match ? {} : null) }) as unknown as Node;
  assert.equal(isQuickChatOutsidePointer(at("[data-html-card-overlay]"), panel), false);
  assert.equal(isQuickChatOutsidePointer(at("[data-bot-slug]"), panel), false);
  assert.equal(isQuickChatOutsidePointer(at(null), panel), true);
  assert.equal(isQuickChatOutsidePointer(at(null), { contains: () => true } as unknown as Node), false);
});

// TASK-1742: an agent send is usually queued, so its turn runs on SSE with no
// local stream. Quick reply must still show the turn running, with the same
// live status pip as the rail and the live reply as it arrives.
test("an SSE-driven turn shows Working, the rail's busy pip and Thinking", () => {
  try {
    busyIds = new Set(["bot_a"]);
    liveTurn = { content: "", model: null, isStreaming: true, hasStream: true };
    const html = render();
    assert.match(html, /data-quick-chat-status="working"/);
    assert.match(html, /animate-aura-breathe/);
    assert.match(html, />Thinking</);
    liveTurn = { ...liveTurn, content: "Halfway through the reply" };
    const partial = render();
    assert.match(partial, /Halfway through the reply/);
    assert.doesNotMatch(partial, />Thinking</);
  } finally {
    busyIds = new Set();
    liveTurn = { content: "", model: null, isStreaming: false, hasStream: false };
  }
});

test("another bot's turn leaves Quick reply Idle with no Thinking row", async () => {
  // A server render reads the store's initial state.
  const turns = (await import("@/lib/runningTurnsKnown")).useRunningTurnsKnown.getInitialState();
  try {
    busyIds = new Set(["bot_b"]);
    assert.match(render(), /data-quick-chat-status="checking…"/); // running turns not listed yet
    turns.known = true;
    const html = render();
    assert.match(html, /data-quick-chat-status="idle"/);
    assert.doesNotMatch(html, />Thinking</);
    assert.doesNotMatch(html, /animate-aura-breathe/);
  } finally {
    busyIds = new Set();
    turns.known = false;
  }
});

// TASK-1742, TASK-4146: a finished reply shows once, whichever of its copies
// (local stream, the turn's end event, history) have arrived. All share one id.
type Input = Parameters<typeof composeQuickTranscript>[0];
const user = { id: "u1", role: "user" as const, content: "hi", timestamp: "2026-11-04T06:00:00Z" };
const base: Input = { slug: "bot_a", historyMessages: [], messages: [user], turnRows: [], botStreams: [], busy: false, liveContent: "" };
const answers = (input: Input) =>
  composeQuickTranscript(input).transcriptMessages.filter((m) => m.role === "assistant").map((m) => m.content);

const reply = (content: string) => ({ id: "a1", role: "assistant" as const, content, timestamp: "2026-11-04T06:00:04Z" });

test("a settled local stream's answer is not repeated by the turn's end event", () => {
  const done = {
    status: "idle", content: "Finished ans", startedAt: 1, userMessage: user,
    assistantMessage: { id: "a1", role: "assistant", content: "", timestamp: "2026-11-04T06:00:01Z" },
  } as Input["botStreams"][number];
  assert.deepEqual(answers({ ...base, botStreams: [done], turnRows: [reply("Finished answer")] }), ["Finished answer"]);
});

test("a reply from the turn's end event shows once, before and after history carries it", () => {
  const turnRows = [reply("Queued turn answer")];
  assert.deepEqual(answers({ ...base, turnRows }), ["Queued turn answer"]);
  assert.deepEqual(answers({ ...base, turnRows, historyMessages: [reply("Queued turn answer, as saved")] }), ["Queued turn answer, as saved"]);
});

test("while an SSE-only turn runs, its live text is the newest row and marked live", () => {
  const out = composeQuickTranscript({ ...base, busy: true, liveContent: "Partial" });
  const tail = out.transcriptMessages.at(-1)!;
  assert.equal(tail.content, "Partial");
  assert.ok(out.liveMessageIds.has(tail.id!));
});
