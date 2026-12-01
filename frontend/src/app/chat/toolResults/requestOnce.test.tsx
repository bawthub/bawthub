import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { READABLE_REQUEST_EXAMPLES } from "./readableRequestFixtures";
import { ToolBodyFooter, ToolResultFrame } from "./ToolResultParts";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

async function render(node: React.ReactNode) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  return { host, cleanup: async () => { await act(async () => root.unmount()); host.remove(); } };
}

async function openRaw(host: HTMLElement) {
  const raw = [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Raw");
  assert.ok(raw, "Raw toggle stays");
  await act(async () => { raw.click(); });
  return host.querySelector('[data-tool-raw="1"]')?.textContent ?? "";
}

const { call, value } = READABLE_REQUEST_EXAMPLES[0];

test("expanded frame shows the request once; exact request moves into Raw", async () => {
  const ui = await render(
    <ToolResultFrame requestCall={call}>
      <ToolBodyFooter args={call.arguments} result={call.result} expanded />
    </ToolResultFrame>,
  );
  try {
    assert.equal(ui.host.querySelectorAll('[data-tool-readable-request="1"]').length, 1);
    assert.ok(!ui.host.querySelector('[data-tool-request="1"]'), "no second Request disclosure");
    const raw = await openRaw(ui.host);
    assert.match(raw, /Request/);
    // Raw is JSON, so the question appears in its escaped form.
    assert.ok(raw.includes(JSON.stringify(value).slice(1, -1)), "Raw carries the exact request");
  } finally {
    await ui.cleanup();
  }
});

test("expanded frame without Raw (complete result loading) keeps the exact Request disclosure", async () => {
  const ui = await render(
    <ToolResultFrame requestCall={call}>
      <ToolBodyFooter args={call.arguments} result={call.result} expanded raw={false} />
    </ToolResultFrame>,
  );
  try {
    assert.equal(ui.host.querySelectorAll('[data-tool-readable-request="1"]').length, 1);
    assert.ok(ui.host.querySelector('[data-tool-request="1"]'), "exact request stays inspectable without Raw");
  } finally {
    await ui.cleanup();
  }
});

test("preview frame keeps the compact Request disclosure, and Raw stays result-only", async () => {
  const ui = await render(
    <ToolResultFrame>
      <ToolBodyFooter args={call.arguments} result={call.result} />
    </ToolResultFrame>,
  );
  try {
    assert.ok(!ui.host.querySelector('[data-tool-readable-request="1"]'), "previews stay response-first");
    assert.ok(ui.host.querySelector('[data-tool-request="1"]'), "compact Request stays in previews");
    const raw = await openRaw(ui.host);
    assert.doesNotMatch(raw, /Request/);
  } finally {
    await ui.cleanup();
  }
});
