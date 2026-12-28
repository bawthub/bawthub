import assert from "node:assert/strict";
import test from "node:test";
import React, { act, Suspense } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import CompactAssistantTurn from "../CompactAssistantTurn";
import { GenericClaudeBody } from "../toolBodies/GenericToolBodies";
import { BashBody } from "../toolBodies/BashBody";
import { ToolCardExpansionMemory } from "../ToolCardExpansionMemory";
import { ToolRequest, ToolRequestState } from "./ToolRequestResponse";
import type { ToolActivityCall } from "../activity/agentActivity";
import type { TurnModel } from "../turnModel";

const window = new Window({ url: "http://localhost/" });
let width = 375;
const observers = new Set<FixtureResizeObserver>();
class FixtureResizeObserver implements ResizeObserver {
  private targets = new Set<Element>();
  constructor(private callback: ResizeObserverCallback) { observers.add(this); }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); observers.delete(this); }
  resize() {
    this.callback([...this.targets].map(target => ({ target,
      contentRect: { width }, contentBoxSize: [{ inlineSize: width }],
    } as unknown as ResizeObserverEntry)), this);
  }
}
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  ResizeObserver: { configurable: true, value: FixtureResizeObserver },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  requestAnimationFrame: { configurable: true, value: window.requestAnimationFrame.bind(window) },
  cancelAnimationFrame: { configurable: true, value: window.cancelAnimationFrame.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
window.HTMLElement.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, width, 24);

const args = { query: "select:tool_fixture", nested: { marker: "REQUESTTAIL" }, count: 0, enabled: false };
const base: ToolActivityCall = { key: "layout-fixture", name: "ToolSearch", turnId: "fixture", messageId: "fixture",
  index: 1, iteration: 1, createdAt: "2026-11-01T00:00:00Z", status: "completed", arguments: args,
  result: "RESPONSEMARKER" };

async function mount(initialWidth = 375) {
  width = initialWidth;
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const render = async (node: React.ReactNode) => {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><ToolCardExpansionMemory>
      <Suspense fallback={null}>{node}</Suspense>
    </ToolCardExpansionMemory></MemoryRouter></QueryClientProvider>));
  };
  return { host, render, cleanup: async () => {
    await act(async () => root.unmount());
    client.clear(); host.remove();
  } };
}
function request(host: ParentNode) {
  const details = host.querySelector<HTMLDetailsElement>('[data-tool-request="1"]');
  assert.ok(details);
  return details;
}
async function toggle(details: HTMLDetailsElement, open: boolean) {
  await act(async () => {
    details.open = open;
    details.dispatchEvent(new window.Event("toggle") as unknown as Event);
  });
}
async function resize(next: number) {
  await act(async () => {
    width = next;
    for (const observer of [...observers]) observer.resize();
  });
}
function assertOpen(host: ParentNode, open: boolean) {
  assert.equal(request(host).open, open);
  assert.equal(!!host.querySelector('[data-tool-request-full="1"]'), open);
}

for (const size of [320, 375, 599, 600, 960]) {
  for (const expanded of [false, true]) {
    test(`shared body ${size}px ${expanded ? "Full" : "Med"}: collapsed Request follows the response`, async () => {
      const ui = await mount(size);
      try {
        await ui.render(<GenericClaudeBody call={base} expanded={expanded} />);
        assertOpen(ui.host, false);
        const response = ui.host.querySelector('[data-tool-response="1"]');
        assert.match(response?.textContent ?? "", /RESPONSEMARKER/);
        // TASK-2057: Request comes after the response in DOM order at every width.
        assert.ok(response!.compareDocumentPosition(request(ui.host)) & window.Node.DOCUMENT_POSITION_FOLLOWING);
        assert.ok(ui.host.querySelector('[data-split-pane-wide="1"]') === null);
      } finally { await ui.cleanup(); }
    });
  }
}

test("untouched Request stays collapsed and mounted across resizes; controlled toggle is not reader intent", async () => {
  const ui = await mount();
  try {
    await ui.render(<GenericClaudeBody call={base} expanded />);
    const original = request(ui.host);
    assertOpen(ui.host, false);
    for (const next of [960, 375, 600, 599, 960]) {
      await resize(next);
      // Browsers also dispatch toggle when React updates the open attribute.
      await act(async () => original.dispatchEvent(new window.Event("toggle") as unknown as Event));
      assert.ok(request(ui.host) ===original);
      assertOpen(ui.host, false);
    }
  } finally { await ui.cleanup(); }
});

for (const open of [false, true]) {
  test(`explicit ${open ? "expand" : "collapse"} wins through resize, result rerender and Raw`, async () => {
    const ui = await mount(open ? 375 : 960);
    try {
      await ui.render(<GenericClaudeBody call={base} expanded />);
      const original = request(ui.host);
      await toggle(original, open);
      for (const next of [375, 960, 599, 600]) {
        await resize(next);
        await ui.render(<GenericClaudeBody call={{ ...base, result: "UPDATEDRESPONSE" }} expanded />);
        assert.ok(request(ui.host) ===original);
        assertOpen(ui.host, open);
      }
      const rawButton = [...ui.host.querySelectorAll("button")].find(button => button.textContent?.trim() === "Raw");
      assert.ok(rawButton);
      await act(async () => rawButton.click());
      assert.match(ui.host.querySelector('[data-tool-raw="1"]')?.textContent ?? "", /UPDATEDRESPONSE/);
      assertOpen(ui.host, open);
      await act(async () => rawButton.click());
      assertOpen(ui.host, open);
    } finally { await ui.cleanup(); }
  });
}

test("wide pending Request stays collapsed and keeps its node when the result arrives", async () => {
  const ui = await mount(960);
  try {
    await ui.render(<GenericClaudeBody call={{ ...base, status: "pending", result: null }} />);
    assertOpen(ui.host, false);
    const original = request(ui.host);
    await ui.render(<GenericClaudeBody call={base} />);
    assert.ok(request(ui.host) ===original);
    assertOpen(ui.host, false);
  } finally { await ui.cleanup(); }
});

for (const name of ["Read", "Bash", "ToolSearch", "mcp__fixture__unknown", "codex_fixture"]) {
  for (const size of [375, 960]) {
    // Wide Bash with output shows its command pane as the request (TASK-1977).
    if (name === "Bash" && size >= 600) continue;
    test(`${name} ${size}px: default and explicit choice survive Min`, async () => {
      const ui = await mount(size);
      const card = (density: "expanded" | "minimal") => <ClaudeToolCallCard call={{ ...base, name }} defaultExpanded groupViewLevel={density} />;
      try {
        await ui.render(card("expanded"));
        // TASK-2057: Request is a collapsed footer row at every width.
        const defaultOpen = false;
        assertOpen(ui.host, defaultOpen);
        await toggle(request(ui.host), !defaultOpen);
        await ui.render(card("minimal"));
        assert.ok(ui.host.querySelector('[data-tool-request="1"]') === null);
        await ui.render(card("expanded"));
        assertOpen(ui.host, !defaultOpen);
        await ui.render(card("expanded"));
        assertOpen(ui.host, !defaultOpen);
      } finally { await ui.cleanup(); }
    });
  }
}

test("request state is card-local and fresh identities use the layout default", async () => {
  const ui = await mount(960);
  try {
    const card = (key: string) => <ClaudeToolCallCard key={key} call={{ ...base, key }} defaultExpanded groupViewLevel="expanded" />;
    await ui.render([card("one"), card("two")]);
    const cards = ui.host.querySelectorAll(".tool-card");
    await toggle(request(cards[0]), true);
    assertOpen(cards[0], true);
    assertOpen(cards[1], false);
    await ui.render(card("fresh"));
    assertOpen(ui.host, false);
  } finally { await ui.cleanup(); }
});

test("provider keeps explicit disclosure state across independent body mounts", async () => {
  const ui = await mount();
  const node = (visible: boolean, wide: boolean) => <ToolRequestState>{visible && <ToolRequest args={args} defaultExpanded={wide} />}</ToolRequestState>;
  try {
    await ui.render(node(true, false));
    await toggle(request(ui.host), true);
    await ui.render(node(false, false));
    await ui.render(node(true, false));
    assertOpen(ui.host, true);
  } finally { await ui.cleanup(); }
});

test("compact turn keeps Min header-only until reader opens a card, then writes out a Request its summary cuts", async () => {
  const ui = await mount(960);
  const model: TurnModel = { items: [{ kind: "toolrun", calls: [{ call: base, key: base.key }], start: 0 }], childrenByParent: new Map() };
  try {
    await ui.render(<CompactAssistantTurn model={model} />);
    const show = ui.host.querySelector<HTMLButtonElement>('button[aria-label="Show 1 tool call"]');
    assert.ok(show);
    await act(async () => show.click());
    assert.ok(ui.host.querySelector('[data-tool-request="1"]') === null);
    const header = ui.host.querySelector<HTMLElement>('[role="button"][aria-expanded="false"]');
    assert.ok(header);
    await act(async () => header.click());
    assertOpen(ui.host, true);
    await resize(375);
    assertOpen(ui.host, true);
  } finally { await ui.cleanup(); }
});

// `legacy` only flips which way the first toggle goes; both use the one card.
for (const [legacy, name] of [[false, base.name], [true, "tasks_fixture"]] as const) {
  test(`${name} fullscreen shares explicit Request choice without changing defaults`, async () => {
    const ui = await mount(960);
    try {
      await ui.render(<ClaudeToolCallCard call={{ ...base, name }} defaultExpanded groupViewLevel="expanded" />);
      await toggle(request(ui.host), legacy);
      const fullButton = [...ui.host.querySelectorAll<HTMLButtonElement>("button")].find(button =>
        button.title === "Fullscreen" || button.textContent?.trim() === "fullscreen");
      assert.ok(fullButton);
      await act(async () => fullButton.click());
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      assert.ok(dialog);
      assertOpen(dialog, legacy);
      await toggle(request(dialog), !legacy);
      assertOpen(ui.host, !legacy);
      const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close fullscreen"]');
      assert.ok(close);
      await act(async () => close.click());
      assert.ok(document.querySelector('[role="dialog"]') === null);
      assertOpen(ui.host, !legacy);
    } finally { await ui.cleanup(); }
  });
}

test("wide split panes share one row; captions sit in their own row; stacked keeps caption above its pane", async () => {
  const ui = await mount(960);
  const bash: ToolActivityCall = { ...base, name: "Bash", arguments: { command: "echo hi" }, result: "BASHOUT" };
  try {
    await ui.render(<BashBody call={bash} />);
    const grid = ui.host.querySelector<HTMLElement>('[data-split-pane-wide="1"]');
    assert.ok(grid, "Bash with output splits when wide");
    const left = grid.querySelector<HTMLElement>('[data-split-pane="left"]')!;
    const right = grid.querySelector<HTMLElement>('[data-split-pane="right"]')!;
    assert.equal(left.style.gridRow, "2");
    assert.equal(right.style.gridRow, "2");
    const label = grid.querySelector('[data-tool-response-label="1"]')!;
    assert.ok(label && !right.contains(label), "Response caption lives in the shared caption row, not above the output box");
    assert.equal((label.parentElement as HTMLElement).style.gridRow, "1");
    assert.ok(ui.host.querySelector('[data-tool-request="1"]') === null, "wide Bash shows no generic Request row");
    assert.match(left.textContent ?? "", /echo hi/, "command pane carries the request");

    // TASK-2057: generic cards have no Request/Response split; the full-width
    // response is followed by the Request row.
    await ui.render(<GenericClaudeBody call={base} />);
    assert.ok(ui.host.querySelector('[data-split-pane-wide="1"]') === null, "wide generic does not split");
    const genericResponse = ui.host.querySelector('[data-tool-response="1"]')!;
    assert.ok(genericResponse.compareDocumentPosition(request(ui.host)) & window.Node.DOCUMENT_POSITION_FOLLOWING);

    await resize(375);
    await ui.render(<BashBody call={bash} />);
    assert.ok(ui.host.querySelector('[data-split-pane-wide="1"]') === null);
    const stackedRight = ui.host.querySelector<HTMLElement>('[data-split-pane="right"]')!;
    assert.equal(stackedRight.style.gridRow, "");
    const stackedLabel = ui.host.querySelector('[data-tool-response-label="1"]')!;
    assert.ok(stackedLabel.parentElement?.nextElementSibling === stackedRight, "caption directly precedes its pane when stacked");
    assert.ok(ui.host.querySelector('[data-tool-request="1"]'), "stacked Bash keeps its Request row");
  } finally { await ui.cleanup(); }
});
