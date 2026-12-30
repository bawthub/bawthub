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

test("a bot row saves and resets its own override, and shows why a save failed", async (t) => {
  const h = await harness(t);
  let saved = 0;
  await h.render(<List scope={{ type: "bot", slug: "fixture" }} schema={{}} onSaved={() => { saved++; }} resolved={new Map<string, ResolvedSetting>([
    ["history_tokens", { value: 30000, source: "bot" }], ["summary_count", { value: 5, source: "global" }],
  ])} />);
  const raw = "History tokens (raw cap)";
  await enter(h.input(raw), "25000");
  await blur(h.input(raw));
  assert.deepEqual(writes, [["save", "bot", "history_tokens", 25000, "fixture"]]);
  assert.equal(saved, 1);
  await act(async () => (h.host.querySelector('[data-context-key="history_tokens"] [aria-label^="Reset "]') as HTMLButtonElement).click());
  assert.deepEqual(writes[1], ["reset", "bot", "history_tokens", "fixture"]);
  assert.equal(saved, 2);
  // An inherited value can be overridden, but there is nothing to reset.
  assert.ok(h.host.querySelector('[data-context-key="summary_count"] [aria-label^="Reset "]') === null);
  failWrite = true;
  await enter(h.input(raw), "22000");
  await blur(h.input(raw));
  assert.match(h.host.querySelector('[role="alert"]')?.textContent ?? "", /Fixture save failed/);
  assert.equal(saved, 2);
  assert.equal(h.input(raw).value, "30000");
});

test("the budget states the window, the reply reserve and what the next /new uses, with nothing to edit", async (t) => {
  const h = await harness(t);
  const seed = {
    model: "sample-model", budget: { context_window: 200000, effective_reserve: 4096, prompt_budget: 195904 }, stats: { approx_tokens: 5976 },
  } as unknown as ContextSeedResponse;
  await h.render(<Budget seed={seed} />);
  for (const text of ["200,000", "4,096", "195,904", "5,976", "3%"]) assert.ok(h.host.textContent!.includes(text), text);
  assert.equal(h.host.querySelectorAll("input, select").length, 0);
});

test("TASK-2166 global-only list settings stay read-only in bot scope", async (t) => {
  const h = await harness(t);
  await h.render(<List scope={{ type: "bot", slug: "fixture" }} schema={{}}
    resolved={new Map([["request_output_reserve", { value: 4096, source: "global" }]])} onSaved={() => {}} />);
  assert.ok(h.host.querySelector('[aria-label="Output reserve"]') === null);
  assert.ok(h.host.textContent?.includes("4,096"));
  assert.deepEqual(writes, []);
});

const JOB_DEFAULT = { session_gap_seconds: 3600, min_messages_per_session: 2, protected_recent_turns: 3, trigger_tokens: 12000, model: null };
const jobSchema = { summarization_job: { label: "Summarization job parameters", default: JOB_DEFAULT } };
const MIN = "Minimum messages per session";
const globalList = (setting: ResolvedSetting) => (
  <List scope={{ type: "global" }} schema={jobSchema} resolved={new Map([["summarization_job", setting]])} onSaved={() => {}} />
);

test("TASK-3717 changing the minimum message count keeps every other stored job parameter", async (t) => {
  const h = await harness(t);
  await h.render(globalList({ source: "global", value: { min_messages_per_session: 4, trigger_tokens: 9000, model: "example-model", later_key: 1 } }));
  assert.equal(h.input(MIN).value, "4");
  await enter(h.input(MIN), "6");
  await blur(h.input(MIN));
  assert.deepEqual(writes, [["save", "global", "summarization_job",
    { min_messages_per_session: 6, trigger_tokens: 9000, model: "example-model", later_key: 1 }, undefined]]);
});

test("TASK-3717 the minimum shows the default in effect, and saving it doesn't pin the other defaults", async (t) => {
  const h = await harness(t);
  await h.render(globalList({ source: "global", value: { trigger_tokens: 9000 } }));
  assert.equal(h.input(MIN).value, "2");
  await h.render(globalList({ source: "code_default", value: JOB_DEFAULT }));
  await enter(h.input(MIN), "0");
  await blur(h.input(MIN));
  assert.equal(h.input(MIN).value, "2");
  assert.deepEqual(writes, []); // the backend needs at least 1
  await enter(h.input(MIN), "5");
  await blur(h.input(MIN));
  assert.deepEqual(writes, [["save", "global", "summarization_job", { min_messages_per_session: 5 }, undefined]]);
});

test("TASK-3717 the minimum is marked set globally only when it is itself stored", async (t) => {
  const h = await harness(t);
  const cases = [
    [{ trigger_tokens: 9000 }, "Built-in default"],
    [{ trigger_tokens: 9000, min_messages_per_session: 2 }, "Set globally"], // same number as the default, but chosen
  ] as const;
  for (const [value, expected] of cases) {
    await h.render(globalList({ source: "global", value }));
    assert.equal(h.input(MIN).value, "2");
    assert.equal(h.host.querySelector('[data-context-key="summarization_job"] [role="img"]')?.getAttribute("aria-label"), expected);
  }
});

test("TASK-3717 fractional hours are kept, other numbers stay whole, and out-of-range numbers never save", async (t) => {
  const h = await harness(t);
  const calls: unknown[] = [];
  const show = (meta: ContextKeyMeta, value: number) => h.render(<Editor key={meta.key} meta={meta} value={value} disabled={false} onCommit={(v) => calls.push(v)} />);
  const type = async (text: string) => { await enter(h.input("History tokens"), text); await blur(h.input("History tokens")); };
  await show({ ...numberMeta, key: "conversation_gap_hours", decimal: true }, 0.5);
  await type("0.75");
  await show(numberMeta, 100);
  await type("12.9");
  await type("-1");
  await show({ ...numberMeta, key: "agent_auto_new_percent", max: 100 }, 80);
  await type("101");
  assert.deepEqual(calls, [0.75, 12]);
});

test("TASK-3717 the global list marks each source and offers the job editor; a bot list shows its minimum read-only", async (t) => {
  const h = await harness(t);
  await h.render(<List scope={{ type: "global" }} schema={jobSchema} onSaved={() => {}} resolved={new Map<string, ResolvedSetting>([
    ["history_tokens", { value: 8000, source: "global" }], ["summary_count", { value: 5, source: "code_default" }],
  ])} />);
  const mark = (key: string) => h.host.querySelector(`[data-context-key="${key}"] [role="img"]`)?.getAttribute("aria-label");
  assert.equal(mark("history_tokens"), "Set globally");
  assert.equal(mark("summary_count"), "Built-in default");
  assert.match(h.host.textContent!, /Advanced job parameters/);
  await h.render(<List scope={{ type: "bot", slug: "fixture" }} schema={jobSchema} onSaved={() => {}} resolved={new Map([
    ["history_tokens", { value: 8000, source: "bot" }],
  ])} />);
  assert.equal(mark("history_tokens"), "Set for this bot");
  assert.ok(h.host.querySelector('[data-context-key="summarization_job"]'));
  assert.ok(h.host.querySelector('[data-context-key="summarization_job"] input') === null);
  assert.doesNotMatch(h.host.textContent!, /Advanced job parameters/);
});

test("TASK-3717 advanced edits must be an object with a usable minimum; labels drop a unit the field shows", async () => {
  const { CONTEXT_GROUPS, contextSettingLabel, objectProblem } = await import("../_lib/contextModel");
  const meta = (key: string) => CONTEXT_GROUPS.flatMap((g) => g.keys).find((k) => k.key === key)!;
  const job = meta("summarization_job");
  for (const bad of [null, 4, [], { min_messages_per_session: 0 }, { min_messages_per_session: 1.5 }, { min_messages_per_session: "4" }]) assert.ok(objectProblem(job, bad), JSON.stringify(bad));
  for (const good of [{}, { min_messages_per_session: 1, trigger_tokens: 5 }]) assert.equal(objectProblem(job, good), null);
  assert.equal(contextSettingLabel(meta("history_max_age_hours"), "Raw history max age (hours)"), "Raw history max age");
  assert.equal(contextSettingLabel(meta("agent_auto_new_percent"), "Start fresh at (% of compact size)"), "Start fresh at (% of compact size)");
});

test("an untouched number never overwrites a value changed elsewhere while it was focused", async (t) => {
  const h = await harness(t);
  const calls: unknown[] = [];
  const render = (value: number) => h.render(<Editor meta={numberMeta} value={value} disabled={false} onCommit={(next) => calls.push(next)} />);
  await render(30000);
  const input = h.input("History tokens");
  await act(async () => input.focus());
  await render(12000);
  await blur(input);
  assert.deepEqual(calls, []);
  assert.equal(input.value, "12000");
});

test("someone who isn't an admin reads every value in the list, with nothing to edit or reset", async (t) => {
  const h = await harness(t);
  const resolved = new Map<string, ResolvedSetting>([["history_tokens", { value: 30000, source: "bot" }]]);
  for (const scope of [{ type: "global" }, { type: "bot", slug: "fixture" }] as const) {
    await h.render(<List scope={scope} schema={{}} resolved={resolved} readOnly />);
    assert.match(h.host.textContent ?? "", /History tokens.*30,000/);
    assert.equal(h.host.querySelectorAll("input, select, textarea, [role=switch], [aria-haspopup=listbox], [aria-label^=Reset]").length, 0);
    assert.doesNotMatch(h.host.textContent ?? "", /Advanced job parameters/);
  }
});

test("TASK-4325: values kept from someone who isn't an admin say so, never a default or a zero budget", async (t) => {
  const h = await harness(t);
  const { buildResolvedFromBot } = await import("../_lib/contextModel");
  const seed = { bot_id: "fixture", model: "sample-model", budget: null, budget_tokens: null, sizing: null, binding_limit: null,
    messages: [], stats: { summary_count: 2, message_count: 3, total_count: 5, approx_tokens: 1200, oldest_timestamp: null, newest_timestamp: null },
  } satisfies ContextSeedResponse;
  await h.render(<List scope={{ type: "bot", slug: "fixture" }} schema={{ history_tokens: { default: 8000 } }}
    resolved={buildResolvedFromBot(null, seed)} readOnly budget={<Budget seed={seed} />} />);
  const rows = [...h.host.querySelectorAll("[data-context-key]")];
  assert.ok(rows.length > 0);
  for (const row of rows) assert.match(row.textContent!, /Admin only$/);
  assert.equal(h.host.querySelectorAll('[role="img"], [role="meter"], input').length, 0);
  assert.match(h.host.textContent!, /Context budget: Only an admin can see this\./);
  assert.match(h.host.textContent!, /1,200 tokens.*3 raw messages/);
  assert.doesNotMatch(h.host.textContent!, /8,000|\d%/);
});
