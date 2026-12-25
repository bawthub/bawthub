import React from "react";
import assert from "node:assert/strict";
import { after, afterEach, before, mock, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { derivePalette } from "@/lib/botColorUtils";
import { observeHeight } from "@/lib/ui/useObservedHeight";

// TASK-1540 (Loopy r1/r2): Quick reply must place itself by its rendered
// height, not a fixed 540px guess. On a 390×720 phone the guess rules out
// "below" and the clamped fallback covers the board card it opened from.

let observedHeight: number | null = null;
mock.module("@/lib/ui/useObservedHeight", {
  namedExports: { useObservedHeight: () => observedHeight, observeHeight },
});
const placements: { width: number; height: number }[] = [];
mock.module("./anchorPlacement", {
  namedExports: {
    placeBesideAnchor: (_anchor: unknown, size: { width: number; height: number }) => {
      placements.push(size);
      return { left: 12, top: 177, originX: 0, originY: -14, side: "below" };
    },
  },
});
let streams: Record<string, unknown> = {};
mock.module("../chat/stream/ChatStreamContext", {
  namedExports: {
    useChatStream: () => ({ streams }),
    useChatStreamActions: () => ({ cancelStream() {} }),
    useChatStreamSummary: () => ({ streamingBotIds: new Set<string>() }),
  },
});

// The rail's lifecycle sources (TASK-1742), controlled per test.
let busyIds = new Set<string>();
mock.module("../chat/stream/useStreamingBotIds", {
  namedExports: { useStreamingBotIds: () => busyIds },
});
let liveTurn = { content: "", model: null, isStreaming: false, hasStream: false };
mock.module("../chat/useMessageStreamState", {
  namedExports: { useActiveBotStream: () => liveTurn },
});

let QuickBotChat: typeof import("./FloatingBotList").QuickBotChat;
let isQuickChatOutsidePointer: typeof import("./FloatingBotList").isQuickChatOutsidePointer;
let composeQuickTranscript: typeof import("./FloatingBotList").composeQuickTranscript;
let shouldDismissOnScroll: typeof import("./FloatingBotList").shouldDismissOnScroll;
before(async () => {
  ({ QuickBotChat, isQuickChatOutsidePointer, composeQuickTranscript, shouldDismissOnScroll } = await import("./FloatingBotList"));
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

// TASK-3008: a live update auto-scrolls the chat transcript beside the rail.
// That scroll must not close an open bot card; a scroll that moves its anchor
// (the rail, or the page) still does.
test("bot card closes only on scrolls that move its anchor", () => {
  const avatar = { nodeType: 1 } as unknown as Node;
  const card = { contains: (n: Node) => n === inCard } as unknown as Node;
  const inCard = { nodeType: 1 } as unknown as Node;
  const scroller = (holds: boolean, rect = { left: 0, right: 100, top: 0, bottom: 100 }) =>
    ({ nodeType: 1, contains: () => holds, getBoundingClientRect: () => rect }) as unknown as EventTarget;
  const transcript = scroller(false);
  const rail = scroller(true);
  assert.equal(shouldDismissOnScroll(transcript, card, avatar), false);
  assert.equal(shouldDismissOnScroll(rail, card, avatar), true);
  assert.equal(shouldDismissOnScroll(inCard, card, avatar), false);
  assert.equal(shouldDismissOnScroll({ nodeType: 9 } as unknown as EventTarget, card, avatar), true);
  // A summoned Home card has only its tile's rect.
  assert.equal(shouldDismissOnScroll(transcript, card, { x: 50, y: 50 }), true);
  assert.equal(shouldDismissOnScroll(transcript, card, { x: 500, y: 50 }), false);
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

test("another bot's turn leaves Quick reply Idle with no Thinking row", () => {
  try {
    busyIds = new Set(["bot_b"]);
    const html = render();
    assert.match(html, /data-quick-chat-status="idle"/);
    assert.doesNotMatch(html, />Thinking</);
    assert.doesNotMatch(html, /animate-aura-breathe/);
  } finally {
    busyIds = new Set();
  }
});

// Codex r1 (TASK-1742): the reply held after a turn ends must never duplicate
// a row that already carries it, whether history is late, failed or landed.
type Input = Parameters<typeof composeQuickTranscript>[0];
const user = { id: "u1", role: "user" as const, content: "hi", timestamp: "2026-11-04T06:00:00Z" };
const base: Input = { slug: "bot_a", historyMessages: [], messages: [user], botStreams: [], busy: false, liveContent: "", settlingReply: null };
const answers = (input: Input) =>
  composeQuickTranscript(input).transcriptMessages.filter((m) => m.role === "assistant").map((m) => m.content);

test("a settled local stream's answer is not repeated by the held reply (history late or failed)", () => {
  const done = {
    status: "idle", content: "Finished answer", startedAt: 1, userMessage: user,
    assistantMessage: { id: "a1", role: "assistant", content: "", timestamp: "2026-11-04T06:00:01Z" },
  } as Input["botStreams"][number];
  assert.deepEqual(answers({ ...base, botStreams: [done], settlingReply: { content: "Finished answer", at: 2 } }), ["Finished answer"]);
});

test("an SSE-only reply is held until history carries it, then shown once", () => {
  const settling = { content: "Queued turn answer", at: Date.parse("2026-11-04T06:00:05Z") };
  assert.deepEqual(answers({ ...base, settlingReply: settling }), ["Queued turn answer"]);
  const committed = { id: "srv-9", role: "assistant" as const, content: "Queued turn answer\n", timestamp: "2026-11-04T06:00:04Z" };
  assert.deepEqual(answers({ ...base, historyMessages: [committed], settlingReply: settling }), ["Queued turn answer\n"]);
});

test("while an SSE-only turn runs, its live text is the newest row and marked live", () => {
  const out = composeQuickTranscript({ ...base, busy: true, liveContent: "Partial" });
  const tail = out.transcriptMessages.at(-1)!;
  assert.equal(tail.content, "Partial");
  assert.ok(out.liveMessageIds.has(tail.id!));
});
