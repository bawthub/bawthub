import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ToolCardDensity } from "./toolCardDensity";
import type { ToolActivityCall } from "./activity/agentActivity";

const win = new Window({ url: "http://localhost/" });
let frames: (() => void)[] = [];
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  localStorage: { configurable: true, value: win.localStorage },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  Element: { configurable: true, value: win.Element },
  Node: { configurable: true, value: win.Node },
  getComputedStyle: { configurable: true, value: win.getComputedStyle.bind(win) },
  ResizeObserver: { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } },
  MutationObserver: { configurable: true, value: win.MutationObserver },
  requestAnimationFrame: { configurable: true, value: (run: () => void) => frames.push(run) },
  cancelAnimationFrame: { configurable: true, value: () => {} },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// Layout the DOM shim does not do: 20px per line in a 100px window.
const LINE = 20;
const VIEW = 100;
Object.defineProperties(win.HTMLElement.prototype, {
  clientHeight: { configurable: true, get: () => VIEW },
  scrollHeight: { configurable: true, get(this: HTMLElement) { return (this.textContent ?? "").split("\n").length * LINE; } },
});

// A 34px header, a 250px text pane, and 90px of path, details and footer rows.
const HEIGHTS: [string, number][] = [["tool-card-head", 34], ["tool-card", 374]];
Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", {
  configurable: true,
  get(this: HTMLElement) { return HEIGHTS.find(([name]) => this.classList.contains(name))?.[1] ?? (this.tagName === "PRE" ? 250 : 0); },
});

const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i}`).join("\n");
const args = (name: string, count: number) =>
  name === "Bash" ? { command: lines(count) }
    : name === "Edit" ? { file_path: "/tmp/a.ts", old_string: "before", new_string: lines(count) }
      : name === "Agent" ? { description: "Say hello", prompt: lines(count) }
      : { file_path: "/tmp/a.ts", content: lines(count) };
const draft = (name: string, count: number): ToolActivityCall => ({
  key: `pane-${name}`, toolUseId: `pane-${name}`, turnId: "t", messageId: "m", createdAt: "2026-01-01T00:00:00Z",
  index: 1, iteration: 1, name, status: "pending", result: null, argsSeq: count, arguments: args(name, count),
});

/** Starts short: a long call opens by itself (TASK-3873), and these cover a card the reader opened. */
async function mount(name: string, count = 2, density: ToolCardDensity = "minimal") {
  const { createRoot } = await import("react-dom/client");
  const { default: ClaudeToolCallCard } = await import("./ClaudeToolCallCard");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const render = (call: ToolActivityCall) => act(async () => root.render(
    <QueryClientProvider client={client}>
      <ClaudeToolCallCard call={call} defaultExpanded={false} groupViewLevel={density} />
    </QueryClientProvider>,
  ));
  await render(draft(name, count));
  const pane = () => host.querySelector<HTMLElement>("[data-tool-draft-pane] > div");
  return {
    host, render, pane,
    clickHeader: () => act(async () => host.querySelector<HTMLElement>(".tool-card-head")!.click()),
    frame: () => act(async () => { const due = frames; frames = []; due.forEach((run) => run()); }),
    scrollTo: (top: number) => act(async () => {
      pane()!.scrollTop = top;
      pane()!.dispatchEvent(new win.Event("scroll") as unknown as Event);
    }),
    cleanup: async () => { await act(async () => root.unmount()); client.clear(); host.remove(); frames = []; },
  };
}

for (const name of ["Bash", "Write", "Edit", "mcp__example__inspect"]) {
  test(`${name}: opened while written, it streams the raw text and swaps once when the writing ends`, async () => {
    const ui = await mount(name);
    try {
      assert.equal(ui.pane() === null, true, "one line until opened");
      await ui.clickHeader();
      assert.match(ui.pane()!.textContent ?? "", /line 0\n[\s\S]*line 1/);
      assert.equal(ui.pane()!.scrollTop, ui.pane()!.scrollHeight, "opens on the newest line");
      await ui.render(draft(name, 40));
      assert.match(ui.pane()!.textContent ?? "", /line 39/);

      const running = { ...draft(name, 40), argsSeq: undefined };
      await ui.render(running);
      assert.equal(ui.pane() === null, true, "the normal view takes over");
      const expanded = () => ui.host.querySelector(".tool-card")!.getAttribute("data-tool-expanded");
      assert.equal(expanded(), "true");
      await ui.render({ ...running, status: "completed", result: "ok" });
      assert.equal(expanded(), "true", "stays open after a fast run");
    } finally { await ui.cleanup(); }
  });
}

test("scrolling up stops following; returning to the end resumes it", async () => {
  const ui = await mount("Write");
  try {
    await ui.clickHeader();
    await ui.render(draft("Write", 20));
    await ui.frame();
    await ui.scrollTo(60);
    await ui.render(draft("Write", 40));
    await ui.frame();
    assert.equal(ui.pane()!.scrollTop, 60, "the reader's place is kept");
    await ui.scrollTo(ui.pane()!.scrollHeight - VIEW);
    await ui.render(draft("Write", 60));
    await ui.frame();
    assert.equal(ui.pane()!.scrollTop, ui.pane()!.scrollHeight);
  } finally { await ui.cleanup(); }
});

for (const density of ["minimal", "preview"] as const) {
  test(`${density}: closed while it is written, a growing draft does not reopen it`, async () => {
    const ui = await mount("Bash", 2, density);
    try {
      await ui.clickHeader();
      await ui.render(draft("Bash", 40));
      await ui.clickHeader();
      await ui.render(draft("Bash", 60));
      assert.equal(ui.pane() === null, true);
      assert.equal(ui.host.querySelector(".tool-card-body") === null, density === "minimal", "one line at Min, the preview at Med");
    } finally { await ui.cleanup(); }
  });
}

test("Agent: its prompt shows as the small draft until the reader opens it", async () => {
  const ui = await mount("Agent", 20);
  try {
    const small = () => ui.host.querySelector("[data-tool-draft-preview]") !== null;
    assert.deepEqual([small(), ui.pane() === null], [true, true]);
    await ui.clickHeader();
    assert.deepEqual([small(), ui.pane() === null], [false, false]);
    assert.match(ui.pane()!.textContent ?? "", /line 19/);
  } finally { await ui.cleanup(); }
});

test("Write: the finished text shares a self-opened card's height, and is whole in one the reader opened", async () => {
  for (const density of ["expanded", "minimal"] as const) {
    const ui = await mount("Write", 2, density);
    try {
      if (density === "minimal") await ui.clickHeader();
      await ui.render({ ...draft("Write", 40), argsSeq: undefined });
      const text = [...ui.host.querySelectorAll<HTMLElement>("pre")].find((el) => /line 39/.test(el.textContent ?? ""))!;
      if (density === "minimal") assert.equal(text.style.maxHeight, "");
      else assert.match(text.style.maxHeight, /30vh.*min\(50dvh, 26rem\) - 90px/);
      assert.match(text.textContent ?? "", /line 0\n/, "every line is still there");
    } finally { await ui.cleanup(); }
  }
});
