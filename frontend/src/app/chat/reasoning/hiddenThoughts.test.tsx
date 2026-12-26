// TASK-4149: Hidden is one tap away on the quick menu and always wins.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolActivityCall } from "../activity/agentActivity";
import type { MessageAuthor } from "../messageAuthor";

const MODE = "chat-reasoning-window-mode";
const KEEP_OPEN = "chat-reasoning-keep-open";
const prefs = new Map<string, unknown>();
beforeEach(() => prefs.clear());

let AssistantTurn: typeof import("../AssistantTurn").AssistantTurn;
let modes: typeof import("./reasoningWindowMode");
before(async () => {
  const real = await import("@/lib/preferences");
  mock.module("@/lib/preferences", {
    namedExports: {
      ...real,
      usePreference: (key: string, fallback: unknown) =>
        [prefs.has(key) ? prefs.get(key) : fallback, (value: unknown) => { prefs.set(key, value); }],
    },
  });
  modes = await import("./reasoningWindowMode");
  ({ AssistantTurn } = await import("../AssistantTurn"));
});
const client = new QueryClient();
after(() => client.clear());

const author: MessageAuthor = {
  entityType: "bot", entityId: "sample", status: "canonical", displayName: "Sample", color: "#888",
  avatar: null, avatarRender: null, presentationResolved: true,
};
const call = (n: number): ToolActivityCall => ({
  key: `tool-${n}`, turnId: "turn-1", messageId: "message-1", createdAt: "2026-08-06T12:00:00Z",
  index: n, iteration: 1, name: "Bash", arguments: {}, result: null, status: "completed", textOffset: 0,
});
const render = (props: Partial<React.ComponentProps<typeof AssistantTurn>>) => renderToStaticMarkup(
  <QueryClientProvider client={client}>
    <AssistantTurn content="" calls={[]} streaming={false} botId="sample" author={author} palette={null} {...props} />
  </QueryClientProvider>,
);
const count = (html: string, part: string) => html.split(part).length - 1;

/** The tile as one render sees it. */
function tile() {
  let seen!: ReturnType<typeof modes.useQuickThinking>;
  const Probe = () => { seen = modes.useQuickThinking(); return null; };
  renderToStaticMarkup(<Probe />);
  return { state: seen[0], tap: seen[1] };
}
/** The full menu's Reasoning row picking a mode. */
function pick(mode: import("./reasoningWindowMode").ReasoningWindowMode) {
  const Probe = () => { modes.useReasoningWindowMode()[1](mode); return null; };
  renderToStaticMarkup(<Probe />);
}

for (const mode of ["auto", "min", "show", "popout"] as const) {
  test(`the tile goes auto, open, hidden and back to ${mode}`, () => {
    prefs.set(MODE, mode);
    assert.equal(tile().state, "auto");
    tile().tap();
    assert.equal(tile().state, "open");
    tile().tap();
    assert.equal(tile().state, "hidden");
    assert.equal(prefs.get(MODE), "hidden");
    tile().tap();
    assert.equal(tile().state, "auto");
    assert.equal(prefs.get(MODE), mode);
  });
}

test("hiding from the full menu shows on the tile, and the tile brings the old mode back", () => {
  prefs.set(MODE, "min");
  prefs.set(KEEP_OPEN, true);
  pick("hidden");
  pick("hidden");
  assert.equal(tile().state, "hidden");
  tile().tap();
  assert.equal(tile().state, "auto");
  assert.equal(prefs.get(MODE), "min");
});

test("thinking hidden before this existed comes back as Auto", () => {
  prefs.set(MODE, "hidden");
  tile().tap();
  assert.equal(prefs.get(MODE), "auto");
});

test("Hidden shows no thoughts, live, finished or reloaded, even with keep-open on", () => {
  const turns = [
    { streaming: true, reasoning: "Secret plan" },
    { streaming: true, calls: [call(0)], reasoningSegments: [{ offset: 0, text: "Secret plan", tools: 1 }] },
    { content: "Answer", reasoningSegments: [{ offset: 0, text: "Secret plan" }] },
    { content: "Answer", reasoning: "Secret plan" },
  ];
  prefs.set(KEEP_OPEN, true);
  for (const turn of turns) assert.match(render(turn), /Secret plan/);
  prefs.set(MODE, "hidden");
  for (const turn of turns) {
    const html = render(turn);
    assert.doesNotMatch(html, /Secret plan|data-thought-row/);
    assert.equal(count(html, "data-typing-indicator"), turn.streaming ? 1 : 0);
  }
});

test("a hidden thought leaves no empty rail behind", () => {
  prefs.set(MODE, "hidden");
  assert.equal(count(render({ content: "Answer", reasoning: "Secret plan" }), "data-turn-work"), 0);
  assert.equal(count(render({ content: "Answer", reasoning: "Secret plan", calls: [call(0)] }), "data-turn-work"), 1);
});
