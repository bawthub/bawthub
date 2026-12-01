import assert from "node:assert/strict";
import test, { before, mock, type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { ContextSeedResponse } from "@/app/tools/api";
import type { ContextKeyMeta, ResolvedSetting } from "../_lib/contextModel";

const window = new Window({ url: "http://localhost/tools/bots?bot=fixture" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const writes: unknown[][] = [];
let failWrite = false;
mock.module("@/app/tools/api", { namedExports: { toolsApi: {
  setRuntimeSetting: async (...args: unknown[]) => {
    writes.push(["save", ...args]);
    if (failWrite) throw new Error("Fixture save failed");
  },
  deleteRuntimeSetting: async (...args: unknown[]) => { writes.push(["reset", ...args]); },
} } });
let Editor: typeof import("./ContextSettingEditor").default;
let List: typeof import("./ContextSettingsList").default;
let Budget: typeof import("./BudgetBreakdown").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ default: Editor } = await import("./ContextSettingEditor"));
  ({ default: List } = await import("./ContextSettingsList"));
  ({ default: Budget } = await import("./BudgetBreakdown"));
  ({ createRoot } = await import("react-dom/client"));
});
const numberMeta: ContextKeyMeta = { key: "history_tokens", fallbackLabel: "History tokens", widget: "int", botOverridable: true };

async function harness(t: TestContext) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  writes.length = 0;
  failWrite = false;
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  return {
    host,
    render: async (node: React.ReactNode) => act(async () => root.render(node)),
    input: (label: string) => {
      const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      assert.ok(input, `Missing input: ${label}`);
      return input;
    },
  };
}
async function enter(input: HTMLInputElement, text: string) {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
}
async function blur(input: HTMLInputElement) { await act(async () => input.blur()); }

test("TASK-2166 list hydrates an idle field after the initial empty query and follows reset/refetch", async (t) => {
  const h = await harness(t);
  const render = (value?: number) => h.render(<List scope={{ type: "bot", slug: "fixture" }} schema={{}}
    resolved={value === undefined ? new Map() : new Map([["history_tokens", { value, source: "bot" }]])} onSaved={() => {}} />);
  await render();
  assert.equal(h.input("History tokens (raw cap)").value, "");
  assert.equal(h.input("History tokens (raw cap)").disabled, true);
  await render(30000);
  assert.equal(h.input("History tokens (raw cap)").value, "30000");
  await render(12000);
  assert.equal(h.input("History tokens (raw cap)").value, "12000");
  assert.deepEqual(writes, []);
});

test("TASK-2166 empty, whitespace, unchanged and numerically unchanged number drafts never save", async (t) => {
  const h = await harness(t);
  const calls: unknown[] = [];
  await h.render(<Editor meta={numberMeta} value={30000} disabled={false} onCommit={(value) => calls.push(value)} />);
  for (const text of ["", "30000", "030000"]) {
    await enter(h.input("History tokens"), text);
    await blur(h.input("History tokens"));
    assert.equal(h.input("History tokens").value, "30000");
  }
  assert.deepEqual(calls, []);
});

test("TASK-2166 an active text draft survives refetch; empty/unchanged text does not commit", async (t) => {
  const h = await harness(t);
  const calls: unknown[] = [];
  const meta: ContextKeyMeta = { ...numberMeta, widget: "string" };
  const render = (value: string) => h.render(<Editor meta={meta} value={value} disabled={false} onCommit={(v) => calls.push(v)} />);
  await render("old");
  await enter(h.input("History tokens"), "mine");
  await render("server");
  assert.equal(h.input("History tokens").value, "mine");
  await blur(h.input("History tokens"));
  assert.deepEqual(calls, ["mine"]);
  for (const text of ["", "  ", "server"]) {
    await enter(h.input("History tokens"), text);
    await blur(h.input("History tokens"));
  }
  assert.deepEqual(calls, ["mine"]);
  assert.equal(h.input("History tokens").value, "server");
});

test("TASK-2166 Enter uses blur once, Escape cancels, and explicit zero remains valid", async (t) => {
  const h = await harness(t);
  const calls: unknown[] = [];
  await h.render(<Editor meta={numberMeta} value={30000} disabled={false} onCommit={(v) => calls.push(v)} />);
  await enter(h.input("History tokens"), "25000");
  await act(async () => h.input("History tokens").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event));
  await blur(h.input("History tokens"));
  assert.deepEqual(calls, [25000]);
  await enter(h.input("History tokens"), "11000");
  await act(async () => h.input("History tokens").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event));
  assert.deepEqual(calls, [25000]);
  await enter(h.input("History tokens"), "0");
  await blur(h.input("History tokens"));
  assert.deepEqual(calls, [25000, 0]);
});

test("TASK-2166 Bounded by shares list save/reset, displays errors, and does not infer permissions from GLOBAL provenance", async (t) => {
  const h = await harness(t);
  const seed = { budget_tokens: 100000, sizing: {
    history_tokens: { value: 30000, source: "bot" },
    history_scope: { value: "inline", source: "bot" },
    history_max_age_hours: { value: 0, source: "default" },
    summary_count: { value: 5, source: "global" },
    seed_message_max_chars: { value: 3000, source: "default" },
  } } as ContextSeedResponse;
  let saved = 0;
  const resolved = new Map<string, ResolvedSetting>(Object.entries(seed.sizing!));
  await h.render(<Budget seed={seed} editor={{ scope: { type: "bot", slug: "fixture" }, resolved, onSaved: () => { saved++; } }} />);
  await enter(h.input("raw cap"), "25000");
  await blur(h.input("raw cap"));
  assert.deepEqual(writes, [["save", "bot", "history_tokens", 25000, "fixture"]]);
  assert.equal(saved, 1);
  await act(async () => (h.host.querySelector('[aria-label="Reset raw cap to default"]') as HTMLButtonElement).click());
  assert.deepEqual(writes[1], ["reset", "bot", "history_tokens", "fixture"]);
  assert.equal(saved, 2);
  assert.equal(h.input("summaries").disabled, false); // registry allows per-bot overrides
  failWrite = true;
  await enter(h.input("raw cap"), "22000");
  await blur(h.input("raw cap"));
  assert.equal(h.host.querySelector('[role="alert"]')?.textContent, "Fixture save failed");
  assert.equal(saved, 2);
  assert.equal(h.input("raw cap").value, "30000");
});

test("TASK-2166 global-only list settings stay read-only in bot scope", async (t) => {
  const h = await harness(t);
  await h.render(<List scope={{ type: "bot", slug: "fixture" }} schema={{}}
    resolved={new Map([["request_output_reserve", { value: 4096, source: "global" }]])} onSaved={() => {}} />);
  assert.ok(h.host.querySelector('[aria-label="Output reserve"]') === null);
  assert.ok(h.host.textContent?.includes("4096"));
  assert.deepEqual(writes, []);
});
