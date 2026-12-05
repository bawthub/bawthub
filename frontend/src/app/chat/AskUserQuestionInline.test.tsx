import assert from "node:assert/strict";
import { before, beforeEach, mock, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolActivityCall } from "./activity/agentActivity";
import type { PendingQuestion } from "./useChatStore";

// Keep the question body's hook state across explicit renders without a browser.
// Shared Request/Response/Raw components still render with React's real hooks.
const realUseState = React.useState;
const realUseMemo = React.useMemo;
const realUseCallback = React.useCallback;
let renderingBody = false;
let cursor = 0;
let states: unknown[] = [];
const useState: typeof React.useState = ((initial: unknown) => {
  if (!renderingBody) return realUseState(initial);
  const index = cursor++;
  if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
  return [states[index], (next: unknown) => {
    states[index] = typeof next === "function" ? next(states[index]) : next;
  }];
}) as typeof React.useState;
const useMemo: typeof React.useMemo = (factory, deps) => renderingBody ? factory() : realUseMemo(factory, deps);
const useCallback: typeof React.useCallback = (callback, deps) => renderingBody ? callback : realUseCallback(callback, deps);
mock.module("react", { defaultExport: React, namedExports: { ...React, useState, useMemo, useCallback } });

let pendingQuestionsByBot: Record<string, Record<string, PendingQuestion>> = {};
const clearPendingQuestion = () => { pendingQuestionsByBot = {}; };
mock.module("./useChatStore", { namedExports: {
  useChatStore: (select: (state: unknown) => unknown) => select({ pendingQuestionsByBot, clearPendingQuestion }),
} });
// The URL (route) bot is a different bot: a pinned/split pane must read its own.
let paneBot = "question-test-bot";
mock.module("@/app/useSelectedBot", { namedExports: { useActiveBot: () => "route-bot" } });
mock.module("./chatPaneBot", { namedExports: { useChatPaneBot: () => paneBot } });
mock.module("@/app/useAppStore", { namedExports: {
  useAppStore: (select: (state: unknown) => unknown) => select({ selectedUser: "question-test-user" }),
} });
const startStream = mock.fn(async () => {});
mock.module("./stream/ChatStreamContext", { namedExports: { useChatStreamActions: () => ({ startStream }) } });
mock.module("./chatDebug", { namedExports: { chatDebug() {} } });
// The real hook needs a QueryClientProvider; the viewer's profile lookup is not under test here.
mock.module("./useViewerAuthor", { namedExports: { useViewerAuthor: () => null } });

let AskUserQuestionInline: typeof import("./AskUserQuestionInline").AskUserQuestionInline;
before(async () => { ({ AskUserQuestionInline } = await import("./AskUserQuestionInline")); });
beforeEach(() => {
  states = [];
  paneBot = "question-test-bot";
  pendingQuestionsByBot = {};
  startStream.mock.resetCalls();
});

const args = { questions: [{
  question: "Which environment should we use?", header: "Environment",
  options: [{ label: "Staging", description: "Use the staging environment" }, { label: "Local" }],
  multiSelect: true,
}] };
function call(overrides: Partial<ToolActivityCall> = {}): ToolActivityCall {
  return { key: "ask-1", toolUseId: "ask-1", turnId: "turn-1", messageId: "message-1",
    createdAt: "2026-10-31T00:00:00Z", index: 0, iteration: 0, name: "AskUserQuestion",
    arguments: args, result: null, status: "completed", ...overrides };
}
function pend(arguments_: unknown = args) {
  pendingQuestionsByBot = { "question-test-bot": { "ask-1": {
    toolUseId: "ask-1", toolName: "AskUserQuestion", arguments: arguments_, turnId: "turn-1",
    sessionKey: null, receivedAt: 0,
  } } };
}
type Element = React.ReactElement<Record<string, unknown>>;
function body(c: ToolActivityCall): React.ReactNode {
  renderingBody = true;
  cursor = 0;
  try {
    const element = AskUserQuestionInline({ call: c });
    return (element.type as (props: { call: ToolActivityCall }) => React.ReactNode)(element.props);
  } finally {
    renderingBody = false;
  }
}
function elements(node: React.ReactNode): Element[] {
  return React.Children.toArray(node).flatMap(child => React.isValidElement<Record<string, unknown>>(child)
    ? [child, ...elements(child.props.children as React.ReactNode)] : []);
}
function button(tree: React.ReactNode, label: string): Element {
  const found = elements(tree).find(el => el.type === "button" && elements(el.props.children as React.ReactNode)
    .some(child => child.props.children === label));
  const direct = elements(tree).find(el => el.type === "button" && React.Children.toArray(el.props.children as React.ReactNode).includes(label));
  assert.ok(found ?? direct, `missing ${label} button`);
  return (found ?? direct)!;
}
function click(tree: React.ReactNode, label: string) {
  (button(tree, label).props.onClick as () => void)();
}
async function settle() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
function html(tree: React.ReactNode) { return renderToStaticMarkup(tree).replace(/&quot;/g, '"'); }
function assertFrame(markup: string) {
  assert.equal((markup.match(/data-tool-request="1"/g) ?? []).length, 1);
  assert.equal((markup.match(/data-tool-response="1"/g) ?? []).length, 1);
  // TASK-2057: the response leads; the raw Request row sits just above Raw.
  assert.ok(markup.indexOf('data-tool-response="1"') < markup.indexOf('data-tool-request="1"'));
  assert.ok(markup.indexOf('data-tool-request="1"') < markup.indexOf(">Raw<"));
  assert.doesNotMatch(markup, /data-tool-raw="1"|data-tool-request-full="1"/);
}
function response(markup: string) { return markup.match(/<section[^>]*data-tool-response="1"[\s\S]*?<\/section>/)?.[0] ?? ""; }

for (const status of ["pending", "completed"] as const) {
  test(`pending row with ${status} call keeps interactive questions outside Response`, () => {
    pend();
    const markup = html(body(call({ status })));
    assertFrame(markup);
    for (const text of ["Which environment should we use?", "Use the staging environment", "Multi-select", "Awaiting your answer", "Send answer", "Skip"]) {
      assert.ok(markup.includes(text), `missing ${text}`);
    }
    assert.match(response(markup), />Response<[\s\S]*No response yet/);
    assert.doesNotMatch(response(markup), /Which environment|Staging|<button|<input/);
    assert.match(markup, /<button[^>]*disabled=""[^>]*>[\s\S]*Send answer/);
  });
}

test("pinned pane finds its own bot's pending question, not the route bot's", () => {
  paneBot = "pinned-bot";
  pend();
  pendingQuestionsByBot = { "pinned-bot": pendingQuestionsByBot["question-test-bot"] };
  const markup = html(body(call({ status: "pending" })));
  assert.ok(markup.includes("Awaiting your answer"));
  assert.ok(markup.includes("Send answer"));
});

test("malformed pending request still gets Request, empty Response and Raw", () => {
  pend("invalid-question-json");
  const markup = html(body(call({ status: "pending" })));
  assertFrame(markup);
  assert.match(markup, /Request[\s\S]*invalid-question-json/);
  assert.match(markup, /Agent question payload could not be parsed/);
  assert.match(response(markup), /No response yet/);
  assert.doesNotMatch(response(markup), /could not be parsed/);
});

test("recorded answer retains the question request above the labelled response", () => {
  const markup = html(body(call({ result: "Recorded answer: Staging" })));
  assertFrame(markup);
  assert.match(markup, /Request[\s\S]*question: Which environment should we use\?/);
  assert.match(response(markup), /Response[\s\S]*You answered[\s\S]*Recorded answer: Staging/);
  assert.doesNotMatch(markup, /Awaiting your answer|Send answer|No response recorded/);
});

for (const [status, error, expected] of [
  ["pending", false, /No response yet/],
  ["completed", false, /No response recorded/],
  ["interrupted", false, /Interrupted; outcome unknown/],
  ["completed", true, /Failed[\s\S]*No response recorded/],
] as const) {
  test(`inactive ${status}/${error} retains explicit response and request`, () => {
    const markup = html(body(call({ status, error })));
    assertFrame(markup);
    assert.match(response(markup), expected);
    assert.match(response(markup), /This question is no longer awaiting an answer/);
    assert.doesNotMatch(markup, /You answered|Send answer/);
  });
}

test("failed recorded result is not presented as a successful user answer", () => {
  const markup = html(body(call({ error: true, result: "Question failed: permission denied" })));
  assertFrame(markup);
  assert.match(response(markup), /Response[\s\S]*Failed[\s\S]*permission denied/);
  assert.doesNotMatch(markup, /You answered|text-emerald/);
});

test("submission error leaves picker actionable and does not invent a tool response", async t => {
  pend();
  const c = call({ status: "pending" });
  click(body(c), "Staging");
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    ok: false, detail: "Answer could not be saved",
  }), { status: 500 }));
  click(body(c), "Send answer");
  await settle();
  const tree = body(c);
  const markup = html(tree);
  assertFrame(markup);
  assert.match(markup, /Answer could not be saved/);
  assert.match(response(markup), /No response yet/);
  assert.doesNotMatch(response(markup), /Answer could not be saved|You answered/);
  assert.equal(button(tree, "Send answer").props.disabled, false);
  assert.ok(pendingQuestionsByBot["question-test-bot"]["ask-1"]);
  assert.equal(startStream.mock.callCount(), 0);
});

test("optimistic answer retains hydrated request after pending clears and Raw keeps the supplied call", async t => {
  pend();
  const c = call({ status: "pending", arguments: null });
  let tree = body(c);
  click(tree, "Staging");
  tree = body(c);
  const input = elements(tree).find(el => el.type === "input")!;
  (input.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Use a sandbox" } });
  tree = body(c);
  assert.equal(button(tree, "Send answer").props.disabled, false);
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    ok: true, live: true, answer: "Optimistic answer: Staging — Use a sandbox",
  }), { status: 200 }));
  click(tree, "Send answer");
  await settle();
  assert.equal(fetchMock.mock.callCount(), 1);
  const [url, options] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "/api/chat/questions/ask-1/answer");
  assert.deepEqual(JSON.parse(String(options?.body)).responses, [{
    question_id: "Environment", selected: ["Staging"], other: "Use a sandbox",
  }]);
  assert.deepEqual(pendingQuestionsByBot, {});
  assert.equal(startStream.mock.callCount(), 0);
  tree = body(c);
  const markup = html(tree);
  assertFrame(markup);
  assert.match(markup, /Request[\s\S]*question: Which environment should we use\?/);
  assert.match(response(markup), /You answered[\s\S]*Optimistic answer: Staging — Use a sandbox/);
  assert.doesNotMatch(markup, /Send answer|No response yet/);
  // TASK-2057: one footer slot carries the shown Request and the Raw payload.
  const footer = elements(tree).find(el => "requestArgs" in el.props);
  assert.equal(footer?.props.requestArgs, args, "the original hydrated request remains available after submission");
  assert.equal(footer?.props.result, c.result, "Raw must not invent the optimistic tool result");
  assert.equal(footer?.props.args, c.arguments, "Raw retains the exact supplied call arguments");
});
