import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act, Suspense, useSyncExternalStore } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ToolActivityCall } from "./agentActivity";

// TASK-2124: the Dividers Show/Hide preference. Hidden renders no divider and
// no slot (tool-run grid, question-slot gutter row, subagent grid), cards keep
// their order, and switching applies live with no remount or refetch.

// A reactive in-memory stand-in for the server-backed preference store.
const prefs = new Map<string, unknown>();
const listeners = new Set<() => void>();
let version = 0;
const setPref = (key: string, value: unknown) => {
  prefs.set(key, value); version += 1; listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
function usePreferences() {
  useSyncExternalStore(subscribe, () => version);
  return {
    get: <T,>(key: string, fallback: T) => (prefs.has(key) ? (prefs.get(key) as T) : fallback),
    set: setPref, remove: (key: string) => setPref(key, undefined), loading: false,
  };
}
mock.module("@/lib/preferences", {
  namedExports: {
    usePreferences,
    usePreference: <T,>(key: string, fallback: T): [T, (v: T) => void] => {
      const { get } = usePreferences();
      return [get(key, fallback), (v: T) => setPref(key, v)];
    },
    PreferencesProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    subjectHeaders: () => ({}),
  },
});
mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });
mock.module("../../diffs/DiffDocumentModal", { defaultExport: () => null });
mock.module("../BotAvatar", { namedExports: { BotAvatar: () => null } });
mock.module("../ClaudeToolCallCard", {
  // TASK-3062: the real card puts its call's caption on its row or under it.
  defaultExport: ({ call }: { call: ToolActivityCall }) => <span data-card={call.toolUseId}><StepCaptionSlot placement="below" /></span>,
});

const win = new Window({ url: "https://example.test/chat/response-dividers" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  ResizeObserver: { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } },
  requestAnimationFrame: { configurable: true, value: win.requestAnimationFrame.bind(win) },
  cancelAnimationFrame: { configurable: true, value: win.cancelAnimationFrame.bind(win) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let StepCaptionSlot: React.ComponentType<{ placement: "row" | "below" }> = () => null;
test.before(async () => { ({ StepCaptionSlot } = await import("../ResponseDivider")); });

const base: ToolActivityCall = {
  key: "k", turnId: "turn-d", messageId: "m", createdAt: "2026-11-07T00:00:00Z",
  index: 1, iteration: 1, textOffset: 0, name: "Read", arguments: { file_path: "/tmp/x" }, status: "completed", result: "ok",
};
const tool = (id: string, responseId: string, index: number, name = "Read"): ToolActivityCall =>
  ({ ...base, key: id, toolUseId: id, responseId, index, name });
const ask = (id: string, responseId: string, index: number): ToolActivityCall => ({
  ...base, key: id, toolUseId: id, responseId, index, name: "AskUserQuestion",
  arguments: { questions: [{ question: "Proceed?", header: "Go", options: [{ label: "Yes" }, { label: "No" }] }] },
  result: "User answered: Yes",
});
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
const sequence = (host: ParentNode) =>
  [...host.querySelectorAll<HTMLElement>("[data-response-divider],[data-card]")]
    .map((el) => el.dataset.card ?? `|${el.dataset.responseDivider}`);

test("preference normalizes to show unless explicitly hidden", async () => {
  const { normalizeResponseDividerMode } = await import("./responseDividerVisibility");
  assert.equal(normalizeResponseDividerMode(undefined), "show");
  assert.equal(normalizeResponseDividerMode("garbage"), "show");
  assert.equal(normalizeResponseDividerMode("show"), "show");
  assert.equal(normalizeResponseDividerMode("hide"), "hide");
});

test("full turn: Hide removes every divider and its slot live; Show restores them", async () => {
  const { AssistantTurn } = await import("../AssistantTurn");
  const { RESPONSE_DIVIDERS_KEY } = await import("./responseDividerVisibility");
  prefs.clear();
  // a, b open r1/r2 as a tool run; q opens r3 at its own question slot.
  const calls = [tool("a", "r1", 1), tool("b", "r2", 2), ask("q", "r3", 3), tool("c", "r3", 4)];
  const ui = await mount();
  try {
    await ui.render(<AssistantTurn content="" calls={calls} streaming={false} botId="test" palette={null} author={author} />);
    const shown = sequence(ui.host);
    assert.ok(shown.includes("|r1") && shown.includes("|r2") && shown.includes("|r3"), `default Show: ${shown}`);
    const rowsShown = ui.host.querySelectorAll("*").length;
    const cardEl = ui.host.querySelector('[data-card="a"]');

    await act(async () => setPref(RESPONSE_DIVIDERS_KEY, "hide"));
    assert.deepEqual(sequence(ui.host), shown.filter((s) => !s.startsWith("|")), "cards keep their order");
    assert.ok(ui.host.querySelector('[role="separator"]') === null, "no separator remains");
    assert.ok(ui.host.querySelectorAll("*").length < rowsShown, "no leftover wrapper/gutter row");
    assert.ok(ui.host.querySelector('[data-card="a"]') === cardEl, "cards are not remounted");
    // TASK-3062: there is no run summary line to keep.
    assert.doesNotMatch(ui.host.textContent ?? "", /Tool activity/);

    await act(async () => setPref(RESPONSE_DIVIDERS_KEY, "show"));
    assert.deepEqual(sequence(ui.host), shown);
  } finally {
    await ui.cleanup();
  }
});

test("minimal turn: dividers keep their own rows, plain label with 1 px row padding; switches live", async () => {
  const { AssistantTurn } = await import("../AssistantTurn");
  const { RESPONSE_DIVIDERS_KEY } = await import("./responseDividerVisibility");
  const { TOOL_CARD_DENSITY_KEY } = await import("../toolCardDensity");
  prefs.clear();
  // Start at medium explicitly; the product default is Auto (TASK-2896).
  prefs.set(TOOL_CARD_DENSITY_KEY, "preview");
  const calls = [tool("a", "r1", 1), tool("b", "r1", 2), tool("c", "r2", 3)];
  const ui = await mount();
  try {
    await ui.render(<AssistantTurn content="" calls={calls} streaming={false} botId="test" palette={null} author={author} />);
    const first = ui.host.querySelector('[data-card="a"]');
    const row = () => ui.host.querySelector('[data-response-divider="r1"]');
    const mediumClass = row()?.className;

    await act(async () => setPref(TOOL_CARD_DENSITY_KEY, "minimal"));
    // TASK-3062: each call's caption closes its steps.
    assert.deepEqual(sequence(ui.host), ["a", "b", "|r1", "c", "|r2"]);
    // TASK-3062: the caption is one plain worded line at every density.
    assert.equal(row()?.className, mediumClass, "caption looks the same at minimal");
    assert.ok(row()?.querySelector(".rounded-full, .border, [class*='backdrop-blur']") == null, "minimal label has no pill");
    assert.doesNotMatch(ui.host.querySelector('[data-response-divider="r1"]')?.parentElement?.className ?? "", /-m[ty]-/, "no negative margin pulling the row into the cards");
    assert.ok(ui.host.querySelector('[data-card="a"]') === first, "cards are not remounted");

    await act(async () => setPref(RESPONSE_DIVIDERS_KEY, "hide"));
    assert.deepEqual(sequence(ui.host), ["a", "b", "c"]);
  } finally {
    await ui.cleanup();
  }
});

test("GroupedToolCards (subagent scope): Hide drops dividers but keeps segment grouping", async () => {
  const { GroupedToolCards } = await import("../GroupedToolCards");
  const { RESPONSE_DIVIDERS_KEY } = await import("./responseDividerVisibility");
  prefs.clear();
  const calls = [tool("x1", "s1", 1, "Grep"), tool("x2", "s2", 2, "Grep"), tool("x3", "s2", 3, "Grep")];
  const { buildResponseScope } = await import("./llmResponses");
  const scope = buildResponseScope(calls);
  const ui = await mount();
  try {
    const node = (
      <GroupedToolCards
        items={calls} getName={(c) => c.name} getKey={(c) => c.key} getCall={(c) => c}
        responseScope={scope} renderCard={(c) => <span data-card={c.toolUseId}><StepCaptionSlot placement="below" /></span>}
      />
    );
    await ui.render(node);
    // TASK-3062: each call's caption closes its steps.
    assert.deepEqual(sequence(ui.host), ["x1", "|s1", "x2", "x3", "|s2"]);
    const cards = Array.from(ui.host.querySelectorAll("[data-card]"));
    const list = ui.host.firstElementChild!;
    // TASK-3062: each caption sits inside its call's last step, not its own row.
    assert.equal(list.children.length, 2, "two grids, no divider rows");
    await act(async () => setPref(RESPONSE_DIVIDERS_KEY, "hide"));
    assert.deepEqual(sequence(ui.host), ["x1", "x2", "x3"]);
    assert.equal(list.children.length, 2, "no row added or removed");
    for (const card of cards) assert.ok(ui.host.contains(card), "toggling does not remount cards");
  } finally {
    await ui.cleanup();
  }
});
