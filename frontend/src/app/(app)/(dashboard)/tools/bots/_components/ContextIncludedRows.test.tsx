import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import type { BotEditorForm } from "../_lib/types";

const window = new Window({ url: "http://localhost/tools/bots" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let globalScope: string | undefined;
let globalSwitch: boolean | undefined;
mock.module("@/app/tools/runtimeSettings", { namedExports: {
  GLOBAL_SETTINGS: { type: "global" },
  useConfigSchema: () => ({ data: { settings: { history_scope: { default: "inline+summaries" } } } }),
  useRuntimeSettings: (scope: { type: string }) => ({ data: scope }),
  runtimeSetting: (data: { type: string } | undefined, key: string) => key === "companion_style"
    ? (data?.type === "bot" ? ownStyle : undefined)
    : key === "history_scope" ? globalScope : key === "session_memory_continuity" ? globalSwitch : undefined,
} });
let ownStyle: boolean | undefined;
const saved: unknown[][] = [];
mock.module("../../settings/context/_components/useContextSettingMutations", { namedExports: {
  useContextSettingMutations: (scope: unknown) => ({
    busyKey: null, error: null,
    save: async (key: string, value: unknown) => { saved.push([scope, key, value]); },
    reset: async (key: string) => { saved.push([scope, key]); },
  }),
} });
mock.module("../../memory/_lib/useCompanionMemory", { namedExports: {
  useCompanionMemory: () => ({ query: { error: null }, data: { memories: [{ status: "active" }, { status: "retired" }], status: { on: false, updates: [] } } }),
} });
let Rows: typeof import("./ContextIncludedRows").ContextIncludedRows;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ ContextIncludedRows: Rows } = await import("./ContextIncludedRows"));
  ({ createRoot } = await import("react-dom/client"));
});

test("the scope edits the page's form; reset returns the scope to what the bot inherits", async (t) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  let form = {} as BotEditorForm;
  function Host() {
    const [value, setValue] = useState<BotEditorForm | null>({
      history_scope: "none", history_scope_override: false, session_memory_continuity: false,
    } as BotEditorForm);
    form = value!;
    return <Rows slug="sample" form={value!} setForm={setValue} botName="Sample" isAgent={false} />;
  }
  const scopeRow = () => host.querySelector('[data-context-key="history_scope"]')!;
  const mark = () => scopeRow().querySelector('[role="img"]')?.getAttribute("aria-label");
  const select = () => scopeRow().querySelector("select") as HTMLSelectElement;

  globalScope = "summaries";
  await act(async () => root.render(<MemoryRouter><Host /></MemoryRouter>));
  // Nothing set on the bot: the inherited value, not the form's leftover.
  assert.equal(select().value, "summaries");
  assert.equal(mark(), "Set globally");
  assert.match(scopeRow().textContent!, /History off · Summaries on/);
  assert.ok(scopeRow().querySelector('[aria-label^="Reset "]') === null);

  await act(async () => {
    select().value = "inline";
    select().dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
  });
  assert.deepEqual([form.history_scope, form.session_memory_continuity, form.history_scope_override], ["inline", true, true]);
  assert.equal(mark(), "Set for Sample");
  assert.match(scopeRow().textContent!, /History on · Summaries off/);

  await act(async () => (scopeRow().querySelector('[aria-label^="Reset "]') as HTMLButtonElement).click());
  assert.equal(form.history_scope_override, false);
  assert.equal(select().value, "summaries");

});

test("the note says nothing is carried when a chat bot's switch is off, and agents ignore that switch", async (t) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); globalSwitch = undefined; });
  const note = async (form: Partial<BotEditorForm>, isAgent: boolean) => {
    await act(async () => root.render(<MemoryRouter><Rows slug="sample" form={form as BotEditorForm} setForm={() => {}} botName="Sample" isAgent={isAgent} /></MemoryRouter>));
    return host.querySelector('[data-context-key="history_scope"]')!.textContent!;
  };
  const inherits = { history_scope: "inline+summaries", history_scope_override: false, session_memory_continuity: true };
  const ownSwitchOff = { ...inherits, history_scope_override: true, session_memory_continuity: false };
  globalScope = "inline+summaries";
  globalSwitch = false;
  assert.match(await note(inherits, false), /Nothing carried · turned off in Settings → Context/);
  assert.match(await note(inherits, true), /History on · Summaries on/);
  assert.match(await note({ ...inherits, history_scope_override: true }, false), /History on · Summaries on/);
  assert.match(await note(ownSwitchOff, false), /Nothing carried · turned off for Sample/);
  globalSwitch = undefined;
  assert.match(await note(inherits, false), /History on · Summaries on/);
});

test("a chat bot shows its memory with a link and talks like a companion at once; an agent has neither", async (t) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); ownStyle = undefined; });
  const form = { history_scope: "none", history_scope_override: true } as BotEditorForm;
  const show = (isAgent: boolean) => act(async () => root.render(<MemoryRouter><Rows slug="sample" form={form} setForm={() => {}} botName="Sample" isAgent={isAgent} /></MemoryRouter>));
  await show(false);
  const memory = host.querySelector('[data-context-key="companion_memory"]')!;
  assert.match(memory.textContent!, /1 memory\. No update yet\./);
  const link = memory.querySelector("a")!;
  assert.deepEqual([link.textContent, link.getAttribute("href")], ["Off · Open Memory", "/bots/memory?bot=sample"]);
  const style = () => host.querySelector('[data-context-key="companion_style"]')!;
  assert.equal(style().querySelector('[role="switch"]')!.getAttribute("aria-checked"), "false");
  await act(async () => (style().querySelector('[role="switch"]') as HTMLButtonElement).click());
  assert.deepEqual(saved.pop(), [{ type: "bot", slug: "sample" }, "companion_style", true]);
  ownStyle = true;
  await show(false);
  await act(async () => (style().querySelector('[aria-label^="Reset "]') as HTMLButtonElement).click());
  assert.deepEqual(saved.pop(), [{ type: "bot", slug: "sample" }, "companion_style"]);
  await show(true);
  assert.ok(host.querySelector('[data-context-key="companion_memory"]') === null && host.querySelector('[data-context-key="companion_style"]') === null);
});
