import assert from "node:assert/strict";
import test from "node:test";
import React, { act, Suspense } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { ToolCardExpansionMemory } from "../ToolCardExpansionMemory";
import type { ToolActivityCall } from "../activity/agentActivity";
import { ToolRequest } from "./ToolRequestResponse";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  requestAnimationFrame: { configurable: true, value: window.requestAnimationFrame.bind(window) },
  cancelAnimationFrame: { configurable: true, value: window.cancelAnimationFrame.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const args = { file_path: "/fixture.ts", command: "printf fixture", task_id: "TASK-42",
  payload: { text: `${"long ".repeat(4000)}REQUESTTAIL`, token: "[REDACTED]" }, enabled: false, count: 0 };
const base: ToolActivityCall = { key: "fixture", name: "Read", turnId: "fixture", messageId: "fixture",
  index: 1, iteration: 1, createdAt: "2026-11-01T00:00:00Z", status: "completed", arguments: args,
  result: "RESPONSETEXT" };

async function mount() {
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
  assert.ok(details, "compact Request summary remains visible");
  return details;
}

function closed(host: ParentNode) {
  assert.equal(request(host).open, false);
  assert.ok(host.querySelector('[data-tool-request-full="1"]') === null, "full args stay lazy");
}

// happy-dom does not implement summary's browser default action. Dispatch the
// native toggle event to exercise React state; the browser fixture clicks it.
async function toggle(details: HTMLDetailsElement, open: boolean) {
  await act(async () => {
    details.open = open;
    details.dispatchEvent(new window.Event("toggle") as unknown as Event);
  });
}

for (const density of ["preview", "expanded"] as const) {
  for (const name of ["Read", "Bash", "mcp__fixture__unknown", "codex_fixture"] as const) {
    test(`${name} ${density}: starts closed, local toggle survives result rerender, new/history mount resets`, async () => {
      const ui = await mount();
      const card = (key: string, result: string) => <ClaudeToolCallCard key={key} call={{ ...base, key, name, result }}
        defaultExpanded groupViewLevel={density} />;
      try {
        await ui.render([card("one", "RESPONSETEXT")]);
        closed(ui.host);
        assert.match(ui.host.querySelector('[data-tool-response="1"]')?.textContent ?? "", /RESPONSETEXT/);
        const details = request(ui.host);
        await toggle(details, true);
        const full = ui.host.querySelector('[data-tool-request-full="1"]')?.textContent ?? "";
        assert.match(full, /REQUESTTAIL/);
        assert.match(full, /\[REDACTED\]/);
        assert.match(full, /"enabled": false/);
        assert.match(full, /"count": 0/);
        assert.deepEqual(JSON.parse(full), args);
        await ui.render([card("one", "UPDATEDRESPONSE")]);
        assert.ok(request(ui.host) ===details, "ordinary result update keeps disclosure instance");
        assert.equal(details.open, true);
        assert.match(ui.host.querySelector('[data-tool-response="1"]')?.textContent ?? "", /UPDATEDRESPONSE/);
        await ui.render([card("one", "UPDATEDRESPONSE"), card("two", "NEWRESPONSE")]);
        // A fresh card is closed even if its Full sibling was explicitly opened.
        const cards = ui.host.querySelectorAll(".tool-card");
        assert.ok(request(cards[0]) === details);
        assert.equal(details.open, true);
        closed(cards[1]);
        await ui.render(card("history-reload", "HISTORYRESPONSE"));
        closed(ui.host);
        await toggle(request(ui.host), true);
        await toggle(request(ui.host), false);
        await ui.render(card("history-reload", "TERMINALRESPONSE"));
        closed(ui.host);
      } finally { await ui.cleanup(); }
    });
  }
}

for (const name of ["Read", "Bash", "mcp__fixture__unknown", "codex_fixture"] as const) {
  test(`${name} Min remains header-only`, async () => {
    const ui = await mount();
    try {
      await ui.render(<ClaudeToolCallCard call={{ ...base, name }} defaultExpanded={false} groupViewLevel="minimal" />);
      assert.ok(ui.host.querySelector('[data-tool-request="1"]') === null);
      assert.ok(ui.host.querySelector('[data-tool-response="1"]') === null);
    } finally { await ui.cleanup(); }
  });
}

test("new Full cards after pending/completed updates never auto-open Request", async () => {
  const ui = await mount();
  try {
    for (const status of ["pending", "completed", "interrupted"] as const) {
      await ui.render(<ClaudeToolCallCard call={{ ...base, name: "Bash", status,
        result: status === "pending" ? null : "RESPONSETEXT" }} defaultExpanded groupViewLevel="expanded" />);
      // TASK-2094: running Bash shows only its command, so no Request row.
      if (status === "pending") assert.ok(ui.host.querySelector('[data-tool-request="1"]') === null);
      else closed(ui.host);
    }
  } finally { await ui.cleanup(); }
});

test("manual Request interaction does not bubble into the outer card and serialization stays lazy", async () => {
  const ui = await mount();
  let outerClicks = 0;
  let serializations = 0;
  const payload = { toJSON() { serializations++; return "escaped <script> & REQUESTTAIL"; } };
  const node = <div onClick={() => outerClicks++}><ToolRequest args={{ task_id: "TASK-42", payload }} /></div>;
  try {
    await ui.render(node);
    closed(ui.host);
    assert.equal(serializations, 0);
    await act(async () => request(ui.host).querySelector("summary")!.click());
    assert.equal(outerClicks, 0);
    await toggle(request(ui.host), true);
    assert.ok(serializations > 0);
    assert.match(ui.host.textContent ?? "", /escaped <script> & REQUESTTAIL/);
    assert.ok(ui.host.querySelector("script") === null);
    await ui.render(node);
    assert.equal(request(ui.host).open, true);
  } finally { await ui.cleanup(); }
});
