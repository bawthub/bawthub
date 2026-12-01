import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act, Suspense } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ToolActivityCall } from "./agentActivity";

// TASK-2110 (Codex finding cmw55wpcf00hw0mktiwvd21e8): an AskUserQuestion that
// opens its LLM response carries that response's divider at its own slot, in
// both the full and compact renderers, and trailing same-response tools add none.
mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });
mock.module("../../diffs/DiffDocumentModal", { defaultExport: () => null });
mock.module("../BotAvatar", { namedExports: { BotAvatar: () => null } });
// Card internals (the live ask picker needs the chat stream) are out of scope;
// a marker keeps each card's slot visible for ordering.
mock.module("../ClaudeToolCallCard", {
  defaultExport: ({ call, callStats }: { call: ToolActivityCall; callStats?: React.ReactNode }) =>
    <span data-card={call.toolUseId}>{callStats}</span>,
});
const win = new Window({ url: "https://example.test/chat/response-boundary" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  ResizeObserver: { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } },
  requestAnimationFrame: { configurable: true, value: win.requestAnimationFrame.bind(win) },
  cancelAnimationFrame: { configurable: true, value: win.cancelAnimationFrame.bind(win) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const base: ToolActivityCall = {
  key: "k", turnId: "turn-q", messageId: "m", createdAt: "2026-11-06T00:00:00Z",
  index: 1, iteration: 1, textOffset: 0, name: "Read", arguments: { file_path: "/tmp/x" }, status: "completed", result: "ok",
};
const ask = (id: string, responseId: string, index: number): ToolActivityCall => ({
  ...base, key: id, toolUseId: id, responseId, index, name: "AskUserQuestion",
  arguments: { questions: [{ question: "Proceed?", header: "Go", options: [{ label: "Yes" }, { label: "No" }] }] },
  result: "User answered: Yes",
});
const tool = (id: string, responseId: string, index: number): ToolActivityCall =>
  ({ ...base, key: id, toolUseId: id, responseId, index });

const author = { entityType: "bot", entityId: "test", status: "canonical", displayName: "Test",
  color: "#888", avatar: null, avatarRender: null, presentationResolved: true } as const;

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const render = async (node: React.ReactNode) => {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
      <Suspense fallback={null}>{node}</Suspense>
    </MemoryRouter></QueryClientProvider>));
  };
  return { host, render, cleanup: async () => {
    await act(async () => root.unmount());
    client.clear(); host.remove();
  } };
}

const dividers = (host: ParentNode) =>
  [...host.querySelectorAll<HTMLElement>("[data-response-divider]")].map((d) => d.getAttribute("data-response-divider"));
/** Document order of dividers and card markers, e.g. ["|r1", "q", "read", "|r2", "q2"]. */
const sequence = (host: ParentNode) =>
  [...host.querySelectorAll<HTMLElement>("[data-response-divider],[data-card]")]
    .map((el) => el.dataset.card ?? `|${el.dataset.responseDivider}`);

// q opens r1 and Read continues r1; q2 is a question-only response r2.
const calls = [ask("q", "r1", 1), tool("read", "r1", 2), ask("q2", "r2", 3)];

test("full renderer: question opens its response's divider; same-response tools add none", async () => {
  const { AssistantTurn } = await import("../AssistantTurn");
  const { buildTurnModel } = await import("../turnModel");
  assert.deepEqual(buildTurnModel({ content: "", calls, streaming: false }).items.map((i) => i.kind),
    ["question", "toolrun", "question"]);
  const ui = await mount();
  try {
    await ui.render(<AssistantTurn content="" calls={calls} streaming={false} botId="test" palette={null} author={author} />);
    assert.deepEqual(dividers(ui.host), ["r1", "r2"]);
    // Questions render as records, not cards: only the Read marker sits between the boundaries.
    assert.deepEqual(sequence(ui.host), ["|r1", "read", "|r2"]);
    const first = ui.host.querySelector('[data-response-divider="r1"]')!;
    assert.match(first.getAttribute("aria-label") ?? "", /^2 tools/, "q + Read counted under one boundary");
  } finally {
    await ui.cleanup();
  }
});

test("compact renderer: question cards carry stats without separate divider rows", async () => {
  const { default: CompactAssistantTurn } = await import("../CompactAssistantTurn");
  const { buildTurnModel } = await import("../turnModel");
  const ui = await mount();
  try {
    await ui.render(<CompactAssistantTurn model={buildTurnModel({ content: "", calls, streaming: false })} />);
    const show = [...ui.host.querySelectorAll<HTMLButtonElement>("button")].find((b) => /^Show \d+ tool call/.test(b.getAttribute("aria-label") ?? ""));
    if (show) await act(async () => show.click());
    assert.deepEqual(sequence(ui.host), ["q", "read", "q2"]);
    assert.deepEqual([...ui.host.querySelectorAll("[data-response-call-stats]")].map((el) => [
      el.getAttribute("data-response-call-stats"), el.closest("[data-card]")?.getAttribute("data-card"),
    ]), [["r1", "q"], ["r2", "q2"]]);
  } finally {
    await ui.cleanup();
  }
});
