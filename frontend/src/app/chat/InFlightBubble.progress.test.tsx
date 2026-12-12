import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act, createContext, useContext } from "react";
import { canonicalMessageAuthor } from "./messageAuthor";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ActiveStream } from "./stream/streamTypes";
import type { ToolActivityCall } from "./activity/agentActivity";

const window = new Window({ url: "http://localhost/chat/progress-fixture" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: clearTimeout },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let streams: Record<string, ActiveStream> = {};
// Synthetic stream snapshots, real useInFlightTurn selection and renderer. No
// provider, history, model, service or tool execution requests are made.
const StreamSnapshots = createContext<{ streams: Record<string, ActiveStream> }>({ streams });
mock.module("./stream/ChatStreamContext", { namedExports: { useChatStream: () => useContext(StreamSnapshots) } });
mock.module("./changedFiles/ChangedFilesTurnCard", { defaultExport: () => null });
mock.module("./ClaudeToolCallCard", { defaultExport: () => <div data-existing-tool>Existing tool UI</div> });
let InFlightBubble: typeof import("./InFlightBubble").InFlightBubble;
let useChatStore: typeof import("./useChatStore").useChatStore;
let publishPhase: typeof import("./status/liveUpstreamStatus").publishLiveUpstreamStatus;
let clearPhase: typeof import("./status/liveUpstreamStatus").clearBotLiveUpstreamStatus;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ InFlightBubble } = await import("./InFlightBubble"));
  ({ useChatStore } = await import("./useChatStore"));
  ({ publishLiveUpstreamStatus: publishPhase, clearBotLiveUpstreamStatus: clearPhase } = await import("./status/liveUpstreamStatus"));
  ({ createRoot } = await import("react-dom/client"));
});
const bot = "progress-fixture";
const message = "progress-user";
function stream(status: ActiveStream["status"] = "streaming", content = ""): ActiveStream {
  return { botId: bot, userId: "fixture", userMessageId: message, assistantMessageId: "progress-assistant", sessionId: "fixture-session",
    status, content, reasoning: "", reasoningUpdatedAt: null, reasoningBreakOffsets: [], reasoningSegments: [],
    userMessage: { id: message, role: "user", content: "Fixture", timestamp: "2026-11-01T00:00:00Z" },
    assistantMessage: { id: "progress-assistant", role: "assistant", content: "", timestamp: "2026-11-01T00:00:00Z" },
    pendingActivity: {}, warnings: [], startedAt: 1000 };
}
async function setup() {
  streams = {}; useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {}, liveChangedFilesByBot: {} }); clearPhase(bot);
  const host = document.createElement("div"); host.style.width = "375px"; document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false, gcTime: 0 } } });
  const render = async (props: Partial<React.ComponentProps<typeof InFlightBubble>> = {}) => act(async () => {
    root.render(<QueryClientProvider client={client}><StreamSnapshots.Provider value={{ streams }}><InFlightBubble botId={bot} userMessageId={message} palette={null} {...props} /></StreamSnapshots.Provider></QueryClientProvider>);
  });
  // TASK-3013: a live bubble holds what it showed (dots included) through the
  // short grace after its stream ends, so the saved reply swaps in one frame.
  const pastGrace = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
  return { host, render, pastGrace, typing: () => [...host.querySelectorAll("[data-typing-indicator]")],
    cleanup: async () => { await act(async () => root.unmount()); client.clear(); clearPhase(bot); host.remove(); } };
}

function originalDots(row: Element) {
  assert.equal(row.getAttribute("role"), "status");
  assert.equal(row.getAttribute("aria-label"), "Typing");
  assert.equal(row.className, "flex gap-1 py-1", "original 32px-wide / 16px-high dots row, not a text replacement");
  const dots = [...row.querySelectorAll("span")];
  assert.deepEqual(dots.map(dot => dot.className), [
    "w-2 h-2 rounded-full animate-bounce",
    "w-2 h-2 rounded-full animate-bounce [animation-delay:150ms]",
    "w-2 h-2 rounded-full animate-bounce [animation-delay:300ms]",
  ]);
  assert.equal(row.textContent, "", "no visible Working text");
  assert.ok(row.closest(".invisible, [aria-hidden='true']") === null, "never blink into an invisible status replacement");
}

test("admitting and admitted blank/whitespace show the original three animated dots; queue does not", async () => {
  const f = await setup();
  try {
    // TASK-2067: the placeholder paints on send, while the stream is admitting.
    streams.one = stream("admitting"); await f.render(); assert.equal(f.typing().length, 1);
    originalDots(f.typing()[0]);
    streams = {}; await f.render(); assert.equal(f.typing().length, 1, "grace keeps the dots"); await f.pastGrace(); assert.equal(f.typing().length, 0, "queue receipt is not model admission");
    streams.one = stream(); await f.render(); assert.equal(f.typing().length, 1);
    const dots = f.typing()[0]; originalDots(dots);
    const shell = f.host.querySelector("[data-assistant-bubble]");
    for (const content of ["\n\n", " \t\n", "\n\n\n"]) {
      streams.one = stream("streaming", content); await f.render();
      assert.ok(f.typing()[0] === dots, "whitespace must not remount/flash the dots");
      assert.ok(f.host.querySelector("[data-assistant-bubble]") === shell); originalDots(dots);
    }
    assert.doesNotMatch(f.host.textContent!, /Working/);
  } finally { await f.cleanup(); }
});

test("dots stay visible until throttled content paints, preserving shell into content and commit", async () => {
  const f = await setup();
  try {
    streams.one = stream(); await f.render(); const dots = f.typing()[0];
    const shell = f.host.querySelector("[data-assistant-bubble]"); assert.ok(shell);
    streams.one = stream("streaming", "Actual answer"); await f.render();
    assert.ok(f.typing()[0] === dots, "no empty frame during the existing markdown throttle");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 175)); });
    assert.match(f.host.textContent!, /Actual answer/); assert.equal(f.typing().length, 0);
    assert.ok(f.host.querySelector("[data-assistant-bubble]") === shell);
    await f.render({ committed: { content: "Actual answer", calls: [], streaming: false, author: canonicalMessageAuthor("bot", bot), palette: null } });
    assert.ok(f.host.querySelector("[data-assistant-bubble]") === shell, "commit must retain the same rendered shell");
    assert.equal(f.typing().length, 0);
  } finally { await f.cleanup(); }
});

test("phase and live reasoning cannot turn the admitted shell into an empty invisible bubble", async () => {
  const f = await setup();
  try {
    streams.one = stream("streaming", "\n\n"); await f.render();
    const shell = f.host.querySelector("[data-assistant-bubble]"); const dots = f.typing()[0]; assert.ok(shell);
    const unchanged = () => { assert.ok(f.host.querySelector("[data-assistant-bubble]") === shell); assert.equal(f.typing().length, 1); assert.ok(f.typing()[0] === dots); originalDots(dots); };
    for (const phase of ["waiting_model", "reasoning", "retrying", "reconnecting", "compacting", "stalled"] as const) {
      await act(async () => publishPhase({ botId: bot, turnId: "progress-turn", userMessageId: message, phase, state: phase, text: phase, since: 1, updatedAt: 1000 }));
      unchanged();
    }
    await act(async () => clearPhase(bot)); unchanged();
    streams.one = { ...stream(), reasoning: "Observed reasoning" }; await f.render(); unchanged();
    streams.one = { ...stream(), reasoningSegments: [{ offset: 0, text: "Observed reasoning segment" }] }; await f.render(); unchanged();
    streams.one = stream(); await f.render(); unchanged();
    assert.ok(f.host.querySelector(".invisible") === null);
    assert.doesNotMatch(f.host.textContent!, /Working/);
  } finally { await f.cleanup(); }
});

test("existing tool cards own their path; trailing reasoning reuses one original dots shell", async () => {
  const f = await setup();
  try {
    streams.one = stream(); await f.render(); assert.equal(f.typing().length, 1);
    const call: ToolActivityCall = { key: "existing", turnId: "progress-turn", messageId: message, index: 0, iteration: 1, name: "Read", arguments: {}, result: null, status: "pending", textOffset: 0, createdAt: "2026-11-01T00:00:00Z" };
    await f.render({ calls: [call] }); assert.equal(f.typing().length, 0); assert.ok(f.host.querySelector("[data-existing-tool]"));
    streams.one = { ...stream(), reasoning: "Next step" }; await f.render({ calls: [call] });
    assert.equal(f.typing().length, 1); originalDots(f.typing()[0]); assert.equal(f.host.querySelectorAll("[data-existing-tool]").length, 1);
    const shell = f.host.querySelector("[data-assistant-bubble]");
    streams.one = { ...stream(), reasoningSegments: [{ offset: 0, text: "Next step segment" }] }; await f.render({ calls: [call] });
    assert.equal(f.typing().length, 1); assert.ok(f.host.querySelector("[data-assistant-bubble]") === shell);
  } finally { await f.cleanup(); }
});

test("reply fold survives streaming text and the committed handoff without hiding the tool", async () => {
  const f = await setup();
  try {
    const call: ToolActivityCall = { key: "fold-tool", turnId: "progress-turn", messageId: message, index: 0, iteration: 1, name: "Read", arguments: {}, result: null, status: "pending", textOffset: 0, createdAt: "2026-11-01T00:00:00Z" };
    const initial = "**Answer** begins here. ".repeat(32);
    streams.one = stream("streaming", initial);
    await f.render({ calls: [call] });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 175)); });
    const tool = f.host.querySelector("[data-existing-tool]");
    assert.ok(tool);
    const button = () => f.host.querySelector<HTMLButtonElement>("[data-reply-fold-button]")!;
    const preview = () => f.host.querySelector<HTMLButtonElement>("[data-reply-fold-preview]");
    assert.equal(button().getAttribute("aria-expanded"), "true");
    // TASK-2671: the running reply shows the normal action bar, once, with the
    // compact fold chevron in it rather than a standalone 44 px row.
    assert.equal(f.host.querySelectorAll('[title="Copy message"]').length, 1);
    assert.equal(f.host.querySelectorAll("[data-reply-fold-button]").length, 1);
    // TASK-3062: the action row uses full-size 16 px icons with 44 px targets.
    assert.match(button().className, /size-11/);
    assert.equal(button().querySelector("svg")!.getAttribute("width"), "16");
    await act(async () => button().click());
    assert.equal(button().getAttribute("aria-expanded"), "false");
    assert.match(preview()!.textContent!, /Answer begins here/);
    assert.ok(f.host.querySelector("[data-existing-tool]") === tool);
    assert.ok(tool.closest("[hidden]") === null);
    const final = `${initial}New text keeps arriving.`;
    streams.one = stream("streaming", final);
    await f.render({ calls: [call] });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 175)); });
    assert.ok(preview());
    await f.render({ committed: { content: final, calls: [{ ...call, status: "completed" }], streaming: false, author: canonicalMessageAuthor("bot", bot), palette: null, footer: "Finished actions" } });
    assert.ok(preview());
    assert.ok(f.host.querySelector("[data-existing-tool]") === tool);
    await act(async () => preview()!.click());
    assert.ok(preview() === null);
    assert.match(f.host.textContent!, /New text keeps arriving/);
  } finally { await f.cleanup(); }
});

test("error, cancellation/terminal and grace retain neither dots nor invisible empty replacement", async () => {
  const f = await setup();
  try {
    streams.one = stream(); await f.render(); assert.equal(f.typing().length, 1);
    streams.one = stream("error"); await f.render({ pendingTurn: true }); assert.equal(f.typing().length, 0);
    assert.ok(f.host.querySelector("[data-assistant-bubble]") === null, "error cannot leave an invisible placeholder");
    streams.one = stream(); await f.render(); assert.equal(f.typing().length, 1);
    streams.one = stream("idle"); await f.render(); assert.equal(f.typing().length, 1, "grace keeps the dots until the reply mounts"); await f.pastGrace(); assert.equal(f.typing().length, 0);
    streams = {}; await f.render(); assert.equal(f.typing().length, 0);
    assert.ok(f.host.querySelector("[data-assistant-bubble]") === null);
  } finally { await f.cleanup(); }
});

test("resumed admitted turn has dots; stale partials and other panes do not", async () => {
  const f = await setup();
  try {
    await act(async () => useChatStore.getState().setPartialResponse(bot, message, "\n\n")); await f.render(); assert.equal(f.typing().length, 0);
    await act(async () => useChatStore.getState().setPartialStartedAt(bot, message, 1000)); await f.render(); assert.equal(f.typing().length, 1);
    await act(async () => useChatStore.getState().clearPartialResponse(bot, message)); await f.render({ pendingTurn: true }); assert.equal(f.typing().length, 1);
    await f.render({ pendingTurn: false }); await f.pastGrace(); assert.equal(f.typing().length, 0);
    streams.other = { ...stream(), userMessageId: "different-message" }; await f.render(); assert.equal(f.typing().length, 0);
    streams = {}; await f.render({ userMessageId: "other-pane" }); assert.equal(f.typing().length, 0);
  } finally { await f.cleanup(); }
});
