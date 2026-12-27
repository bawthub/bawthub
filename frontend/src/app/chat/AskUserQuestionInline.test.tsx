import assert from "node:assert/strict";
import test, { before, beforeEach, mock, type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { ToolActivityCall } from "./activity/agentActivity";

/** The one question picker and its read-only record, as a tool card and as a form (TASK-4067). */
const window = new Window({ url: "http://localhost/tasks" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Node: { configurable: true, value: window.Node },
  Event: { configurable: true, value: window.Event },
  KeyboardEvent: { configurable: true, value: window.KeyboardEvent },
  localStorage: { configurable: true, value: window.localStorage },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
// The route's bot is a different one: a pinned or split pane must read its own.
let paneBot = "helper";
mock.module("./chatPaneBot", { namedExports: { useChatPaneBot: () => paneBot } });
mock.module("@/lib/useAppStore", { namedExports: {
  useAppStore: (select: (state: unknown) => unknown) => select({ selectedUser: "viewer" }),
} });
const startStream = mock.fn(async () => {});
mock.module("./stream/ChatStreamContext", { namedExports: { useChatStreamActions: () => ({ startStream }) } });
mock.module("./useViewerAuthor", { namedExports: { useViewerAuthor: () => null } });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [{ slug: "helper", name: "Helper" }] }) } });
mock.module("@/lib/bots/useBotColors", { namedExports: { useBotColors: () => ({}) } });
mock.module("@/lib/bots/BotChip", { namedExports: { BotChip: ({ name }: { name: string }) => <span>{name}</span> } });

let AskUserQuestionInline: typeof import("./AskUserQuestionInline").AskUserQuestionInline;
let QuestionForm: typeof import("./QuestionPicker").QuestionForm;
let useChatStore: typeof import("./useChatStore").useChatStore;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ AskUserQuestionInline } = await import("./AskUserQuestionInline"));
  ({ QuestionForm } = await import("./QuestionPicker"));
  ({ useChatStore } = await import("./useChatStore"));
  ({ createRoot } = await import("react-dom/client"));
});
beforeEach(() => {
  paneBot = "helper";
  useChatStore.setState({ pendingQuestionsByBot: {}, resolvedQuestionsByBot: {} });
  startStream.mock.resetCalls();
  document.body.innerHTML = "";
});

const args = { questions: [{
  question: "Which environment should we use?", header: "Environment",
  options: [{ label: "Staging", description: "Use the staging environment" }, { label: "Local" }],
  multiSelect: true,
}] };
const open = { toolUseId: "ask-1", toolName: "AskUserQuestion", arguments: args as unknown, turnId: "turn-1", sessionKey: null, receivedAt: 0 };
const pend = (over = {}, bot = "helper") => useChatStore.setState({ pendingQuestionsByBot: { [bot]: { "ask-1": { ...open, ...over } } } });
const call = (over: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key: "ask-1", toolUseId: "ask-1", turnId: "turn-1", messageId: "message-1",
  createdAt: "2026-10-31T00:00:00Z", index: 0, iteration: 0, name: "AskUserQuestion",
  arguments: args, result: null, status: "completed", ...over,
});

async function mount(t: TestContext, node: React.ReactNode) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(node));
  t.after(() => act(async () => root.unmount()));
  return host;
}
const card = (t: TestContext, over: Partial<ToolActivityCall> = {}) => mount(t, <AskUserQuestionInline call={call(over)} />);
const text = () => document.body.textContent ?? "";
const dialogOpen = () => document.querySelectorAll('[role="dialog"]').length === 1;
const find = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
const press = async (label: string) => {
  const target = find(label);
  assert.ok(target, `missing ${label} button`);
  await act(async () => { target.click(); });
};
const reply = (t: TestContext, body: unknown, status = 200) =>
  t.mock.method(globalThis, "fetch", async () => Response.json(body, { status }));
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

test("an open question is a bar whose picker opens full screen and keeps its draft when minimized", async (t) => {
  pend();
  const host = await card(t, { status: "pending" });
  assert.match(host.textContent ?? "", /Question[\s\S]*Which environment should we use\?[\s\S]*2 options/);
  assert.equal(dialogOpen(), false);
  await press("Which environment");
  assert.equal(dialogOpen(), true);
  assert.match(text(), /Use the staging environment[\s\S]*Skip[\s\S]*Send answer/);
  assert.equal(find("Send answer")?.disabled, true);
  await press("Staging");
  await press("Minimize");
  assert.equal(dialogOpen(), false);
  await press("Which environment");
  assert.equal(find("Staging")?.getAttribute("aria-checked"), "true");
});

test("Escape closes the picker, and nothing inside it reaches the host card", async (t) => {
  pend();
  const clicked = mock.fn();
  await mount(t, <div onClick={clicked}><AskUserQuestionInline call={call({ status: "pending" })} /></div>);
  await press("Which environment");
  await press("Staging");
  assert.equal(clicked.mock.callCount(), 0);
  await act(async () => {
    find("Staging")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.equal(dialogOpen(), false);
});

test("sending records the picks and turns the card into the answer", async (t) => {
  pend();
  const fetchMock = reply(t, { ok: true, live: true, answer: "Environment: Staging" });
  await card(t, { status: "pending", arguments: null });
  await press("Which environment");
  await press("Staging");
  await press("Send answer");
  await settle();
  const [url, init] = fetchMock.mock.calls[0].arguments as unknown as [string, RequestInit];
  assert.equal(url, "/api/chat/questions/ask-1/answer");
  assert.deepEqual(JSON.parse(String(init.body)).responses, [{ question_id: "Environment", selected: ["Staging"] }]);
  assert.deepEqual(useChatStore.getState().pendingQuestionsByBot.helper ?? {}, {});
  assert.equal(useChatStore.getState().resolvedQuestionsByBot.helper["ask-1"].status, "answered");
  assert.match(text(), /answered[\s\S]*✓Staging/);
  assert.equal(dialogOpen(), false);
  assert.equal(startStream.mock.callCount(), 0);
});

test("a failed send says why and keeps the pick", async (t) => {
  pend();
  reply(t, { ok: false, detail: "Answer could not be saved" }, 500);
  await mount(t, <QuestionForm question={open} botId="helper" />);
  await press("Staging");
  await press("Send answer");
  await settle();
  assert.match(text(), /Answer could not be saved/);
  assert.equal(find("Staging")?.getAttribute("aria-checked"), "true");
  assert.equal(find("Send answer")?.disabled, false);
  assert.ok(useChatStore.getState().pendingQuestionsByBot.helper["ask-1"]);
});

test("Skip dismisses without an answer", async (t) => {
  pend();
  const fetchMock = reply(t, { ok: true, live: true });
  await mount(t, <QuestionForm question={open} botId="helper" />);
  await press("Skip");
  await settle();
  const init = (fetchMock.mock.calls[0].arguments as unknown as [string, RequestInit])[1];
  assert.equal(JSON.parse(String(init.body)).dismiss, true);
  assert.equal(useChatStore.getState().resolvedQuestionsByBot.helper["ask-1"].status, "skipped");
});

test("a card reads its own pane's bot", async (t) => {
  paneBot = "pinned";
  pend({}, "pinned");
  await card(t, { status: "pending" });
  assert.ok(find("Which environment"));
});

test("an unreadable question says so and offers no picker", async (t) => {
  pend({ arguments: "invalid-question-json" });
  await card(t, { status: "pending" });
  assert.match(text(), /couldn't be read/);
  await mount(t, <QuestionForm question={{ ...open, arguments: null }} botId="helper" />);
  assert.equal(find("Send answer") === undefined, true);
});

test("a turn log's own result shows what was picked", async (t) => {
  await card(t, { result: 'Your questions have been answered: "Which environment should we use?"="Staging, with a sandbox". You can now continue with these answers in mind.' });
  assert.match(text(), /answered[\s\S]*✓Staging[\s\S]*with a sandbox/);
});

test("a dismissed question reads skipped", async (t) => {
  await card(t, { result: "[Question dismissed by user.]" });
  assert.match(text(), /skipped/);
  assert.doesNotMatch(text(), /✓/);
});

test("a question left behind by a new chat reads not answered (TASK-4464)", async (t) => {
  await card(t, { result: "[The user started a new chat instead of answering this form. End your turn now.]" });
  assert.match(text(), /not answered/);
  assert.doesNotMatch(text(), /✓/);
});

for (const [status, error, expected] of [
  ["pending", false, /No response yet/],
  ["completed", false, /No response recorded/],
  ["interrupted", false, /Interrupted; outcome unknown/],
] as const) {
  test(`a closed ${status} question with no recorded answer says so`, async (t) => {
    await card(t, { status, error });
    assert.match(text(), expected);
    assert.match(text(), /no longer awaiting an answer/);
  });
}

test("a failed result is shown as is, never as an answer", async (t) => {
  await card(t, { error: true, result: "Question failed: permission denied" });
  assert.match(text(), /permission denied/);
  assert.doesNotMatch(text(), /answered|✓/);
});

test("an earlier question's card never shows the turn's next question", async (t) => {
  pend();
  for (const earlier of [{ toolUseId: "ask-0" }, { toolUseId: undefined, result: "Recorded answer: Local" }]) {
    const host = await card(t, { key: "ask-0", ...earlier });
    assert.equal(host.querySelectorAll('[aria-haspopup="dialog"]').length, 0);
  }
});

test("a waiting call with no SDK id still finds its turn's question", async (t) => {
  pend();
  const host = await card(t, { toolUseId: undefined, status: "pending" });
  assert.equal(host.querySelectorAll('[aria-haspopup="dialog"]').length, 1);
});

test("with Tools off, a turn card still shows its open question, and only that one", async (t) => {
  const { default: CompactAssistantTurn } = await import("./CompactAssistantTurn");
  pend();
  const item = (toolUseId: string) => ({ kind: "question" as const, call: call({ key: toolUseId, toolUseId, status: "pending" }), key: toolUseId, start: 0 });
  const model = { items: [item("ask-0"), item("ask-1")] } as unknown as import("./turnModel").TurnModel;
  const host = await mount(t, <CompactAssistantTurn model={model} loading={false} streaming={false} />);
  assert.match(host.textContent ?? "", /Tools off/);
  assert.equal(host.querySelectorAll('[aria-haspopup="dialog"]').length, 1);
});
