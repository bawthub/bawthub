import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolActivityCall } from "./activity/agentActivity";
import type { TurnInterrupt } from "./interruptTimeline";
import type { MessageAuthor } from "./messageAuthor";

// The changed-files card pulls Vite-only asset queries (`*.svg?no-inline`) that
// bare node cannot load; these turns render no changed files.
mock.module("./changedFiles/ChangedFilesTurnCard", { defaultExport: () => null });
// These turns check where thoughts sit, so render with thoughts shown; the
// default Auto mode tucks settled thoughts behind the reply's lightbulb.
before(async () => {
  const realMode = await import("./reasoning/reasoningWindowMode");
  mock.module("./reasoning/reasoningWindowMode", {
    namedExports: { ...realMode, useReasoningWindowMode: () => ["show", () => {}] },
  });
  ({ AssistantTurn } = await import("./AssistantTurn"));
});

let AssistantTurn: typeof import("./AssistantTurn").AssistantTurn;
// BotAvatar reads the bot list; clearing the cache drops its gc timers.
const client = new QueryClient();
after(() => client.clear());

const author: MessageAuthor = {
  entityType: "bot", entityId: "al", status: "canonical", displayName: "Al", color: "#888",
  avatar: null, avatarRender: null, presentationResolved: true,
};
const steer: TurnInterrupt = {
  offset: 0,
  message: { id: "steer-1", role: "user", content: "it's actually brave" } as TurnInterrupt["message"],
};
const toolCall: ToolActivityCall = {
  key: "tool-1", turnId: "turn-1", messageId: "message-1", createdAt: "2026-08-06T12:00:00Z",
  index: 0, iteration: 1, name: "Bash", arguments: {}, result: null, status: "completed", textOffset: 0,
};

type TurnProps = React.ComponentProps<typeof AssistantTurn>;
const withDefaults = (props: Partial<TurnProps>): TurnProps => ({
  content: "", calls: [], streaming: true, botId: "al", author, palette: null,
  renderInterrupt: (i) => React.createElement("div", { key: i.message.id, "data-steer": i.message.id }),
  ...props,
});
const inProviders = (node: React.ReactNode) => React.createElement(QueryClientProvider, { client }, node);

function render(props: Partial<TurnProps>): string {
  return renderToStaticMarkup(inProviders(React.createElement(AssistantTurn, withDefaults(props))));
}

// The React keys of the turn's column rows, in order. Markup carries no keys, so
// a probe calls the memoized component's render function inside a render (hooks
// work there) and reads the first keyed array it returns: the column.
function rowKeys(props: Partial<TurnProps>): string[] {
  const impl = (AssistantTurn as unknown as { type: (p: TurnProps) => React.ReactNode }).type;
  let tree: React.ReactNode = null;
  const Probe = () => { tree = impl(withDefaults(props)); return null; };
  renderToStaticMarkup(inProviders(React.createElement(Probe)));
  const column = (node: React.ReactNode): string[] | null => {
    if (Array.isArray(node)) {
      if (node.length > 0 && node.every((n) => React.isValidElement(n) && n.key != null)) {
        return node.map((n) => String((n as React.ReactElement).key));
      }
      for (const n of node) { const found = column(n); if (found) return found; }
      return null;
    }
    return React.isValidElement(node)
      ? column((node.props as { children?: React.ReactNode }).children)
      : null;
  };
  const keys = column(tree);
  assert.ok(keys, "no keyed column rows found");
  return keys;
}

// Each in-flight shell bubble renders exactly three bouncing typing dots.
const shellCount = (html: string) => (html.match(/animate-bounce/g) ?? []).length / 3;

test("a live turn ending on a steer renders one shell bubble", () => {
  const html = render({ interrupts: [steer] });
  assert.match(html, /data-steer="steer-1"/);
  assert.equal(shellCount(html), 1);
});

test("thinking after a steer stays in the one post-steer shell", () => {
  // Regression: the steer shell and the thinking shell were pushed separately,
  // TASK-3013: the collapsed thought line now shows live, inside that one shell.
  const after = render({ interrupts: [steer], reasoningSegments: [{ offset: 0, text: "Weighing it" }] });
  assert.equal(shellCount(after), 1);
});

test("the post-steer shell keeps its row key as thinking starts", () => {
  // Same key before and after reasoning arrives: the shell stays mounted.
  const before = rowKeys({ interrupts: [steer] });
  const after = rowKeys({ interrupts: [steer], reasoningSegments: [{ offset: 0, text: "Weighing it" }] });
  assert.equal(before.length, 2);
  assert.equal(before[0], "steer-1");
  // TASK-3062: the thought is its own rail row before the shell; the shell's
  // key is unchanged, so it stays mounted.
  assert.deepEqual(after, ["steer-1", "think-0", "trailing-shell"]);
  assert.equal(before[1], "trailing-shell");
});

test("thinking after a tool run with no text bubble keeps one shell", () => {
  const html = render({ calls: [toolCall], reasoningSegments: [{ offset: 0, text: "Next step" }] });
  assert.equal(shellCount(html), 1);
});

test("a committed turn ending on a steer renders no shell", () => {
  assert.equal(shellCount(render({ interrupts: [steer], streaming: false, content: "" })), 0);
});

// TASK-2618: reply audio rides directly under the last text bubble, once.
const audioProbe = React.createElement("div", { "data-audio-probe": "" });
const bubbleBodies = (html: string) => html.split("data-assistant-bubble").slice(1);

test("the bubble footer renders once, with the last text bubble", () => {
  const html = render({ streaming: false, content: "Hello there", bubbleFooter: audioProbe, footer: "FOOT" });
  assert.equal(html.split("data-audio-probe").length - 1, 1);
  const bodies = bubbleBodies(html);
  assert.ok(bodies.at(-1)!.indexOf("data-audio-probe") < bodies.at(-1)!.indexOf("FOOT"));
});

test("a turn without a text bubble keeps the bubble footer in its footer row", () => {
  const html = render({ streaming: false, content: "", calls: [toolCall], bubbleFooter: audioProbe, footer: "FOOT" });
  assert.equal(html.split("data-audio-probe").length - 1, 1);
  assert.equal(html.includes("data-assistant-bubble"), false);
});

// TASK-3013: a saved turn whose reasoning has no offsets keeps the thought row
// where it sat live (after the tool run, before the answer), not above the work.
test("saved thought without offsets stays after the tool run, as it was live", () => {
  const order = (html: string) => {
    const tool = html.indexOf("Bash"), thought = html.indexOf("data-thought-row"), answer = html.indexOf("Answer");
    return { tool, thought, answer };
  };
  const live = order(render({ calls: [toolCall], content: "Answer", reasoningSegments: [{ offset: 0, text: "Plan" }] }));
  const saved = order(render({ calls: [toolCall], content: "Answer", streaming: false, reasoning: "Plan" }));
  for (const o of [live, saved]) {
    assert.ok(o.tool !== -1 && o.thought !== -1 && o.answer !== -1, JSON.stringify(o));
    assert.ok(o.tool < o.thought && o.thought < o.answer, JSON.stringify(o));
  }
});

// TASK-3102 r5: the thought being written is open; once the bot moves on it
// folds in place to its preview row.
test("live reasoning is open while written, then folds to its row", () => {
  const writing = render({ calls: [toolCall], content: "", reasoningSegments: [{ offset: 0, text: "Plan line" }] });
  assert.ok(writing.includes('data-reasoning-pane="live"'), "trailing live run shows the live pane");
  assert.ok(writing.includes("Plan line"));
  const answered = render({ calls: [toolCall], content: "Answer", reasoningSegments: [{ offset: 0, text: "Plan line" }] });
  assert.ok(answered.includes('data-reasoning-pane="closed"'), "folds once answer text follows");
  assert.ok(answered.includes("Plan line"), "preview shows its first line");
  const saved = render({ calls: [toolCall], content: "", streaming: false, reasoning: "Plan line" });
  assert.equal(saved.includes('data-reasoning-pane="live"'), false);
  assert.ok(saved.includes("data-thought-row"));
});

// TASK-3102 r5: thoughts between tool calls keep their own place, never merged.
test("a reloaded reply splits its saved reasoning at each call's reasoning offset", () => {
  const r = "Thought one\nThought two\nThought three";
  const a = { ...toolCall, key: "tool-a", callId: "a", index: 0, arguments: { command: "echo first" }, reasoningOffset: 12 };
  const b = { ...toolCall, key: "tool-b", callId: "b", index: 1, arguments: { command: "echo second" }, reasoningOffset: 24 };
  const html = render({ calls: [a, b], content: "Done", reasoning: r, streaming: false });
  const at = (s: string) => html.indexOf(s);
  assert.ok(at("Thought one") < at("echo first"), "first thought before first call");
  assert.ok(at("echo first") < at("Thought two") && at("Thought two") < at("echo second"));
  assert.ok(at("echo second") < at("Thought three"));
  assert.equal(html.split("data-thought-row").length - 1, 3, "three separate rows");
});

test("a live reply watched from the event stream splits its reasoning at the call offsets", () => {
  const r = "Thought one\nThought two";
  const a = { ...toolCall, key: "tool-a", callId: "a", index: 0, arguments: { command: "echo first" }, reasoningOffset: 12 };
  const html = render({ calls: [a], content: "", reasoning: r, streaming: true });
  const at = (s: string) => html.indexOf(s);
  assert.ok(at("Thought one") < at("echo first") && at("echo first") < at("Thought two"));
  assert.equal(html.split("data-thought-row").length - 1, 2, "two separate rows");
  assert.ok(html.includes('data-reasoning-pane="live"'), "the newest thought is the live one");
});

// TASK-3957: the first call splits the reasoning into runs. The thought must keep
// its row key, or it remounts closed and the page drops by its height at once.
test("the first thought keeps its row when the first tool call arrives", () => {
  const r = "Checking the folder first";
  const call = { ...toolCall, reasoningOffset: r.length };
  const thinking = rowKeys({ reasoning: r });
  const acting = rowKeys({ reasoning: r, calls: [call] });
  assert.equal(thinking[0], acting[0]);
});

test("thoughts stamped with tool counts sit between the calls they came between", () => {
  const a = { ...toolCall, key: "tool-a", callId: "a", index: 0, arguments: { command: "echo first" } };
  const b = { ...toolCall, key: "tool-b", callId: "b", index: 1, arguments: { command: "echo second" } };
  const html = render({ calls: [a, b], content: "", reasoningSegments: [
    { offset: 0, text: "Thought one", tools: 0 },
    { offset: 0, text: "Thought two", tools: 1 },
    { offset: 0, text: "Thought three", tools: 2 },
  ] });
  const at = (s: string) => html.indexOf(s);
  assert.ok(at("Thought one") < at("echo first"), "first thought before first call");
  assert.ok(at("echo first") < at("Thought two") && at("Thought two") < at("echo second"));
  assert.ok(at("echo second") < at("Thought three"));
  assert.equal(html.split("data-thought-row").length - 1, 3, "three separate rows");
});

test("TASK-3781: both compactions render in place, live and saved, with one typing shell after a finished one", () => {
  const marker = (offset: number, startedAt: number, state: "compacting" | "success") =>
    ({ key: `compaction-${startedAt}`, state, offset, startedAt });
  const content = "First part.\n\nSecond part.";
  for (const streaming of [true, false]) {
    const html = render({ content, streaming, compactions: [marker(0, 1, "success"), marker(11, 2, streaming ? "compacting" : "success")] });
    const spots = [html.indexOf('data-compaction-state="success"'), html.indexOf("First part."),
      html.lastIndexOf("data-compaction-state="), html.indexOf("Second part.")];
    assert.deepEqual(spots, [...spots].sort((a, b) => a - b));
    assert.equal(html.match(/data-compaction-state=/g)?.length, 2);
  }
  const shells = (state: "compacting" | "success") =>
    render({ content: "Text.", compactions: [marker(5, 1, state)] }).match(/data-typing-indicator/g)?.length ?? 0;
  assert.equal(shells("success"), 1);
  assert.equal(shells("compacting"), 0);
});
