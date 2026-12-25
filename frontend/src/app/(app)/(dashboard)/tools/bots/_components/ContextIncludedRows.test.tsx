import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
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
  useRuntimeSettings: () => ({ data: {} }),
  runtimeSetting: (_data: unknown, key: string) => key === "history_scope" ? globalScope : globalSwitch,
} });
let Rows: typeof import("./ContextIncludedRows").ContextIncludedRows;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ ContextIncludedRows: Rows } = await import("./ContextIncludedRows"));
  ({ createRoot } = await import("react-dom/client"));
});

test("scope and long-term memory edit the page's form; reset returns the scope to what the bot inherits", async (t) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  let form = {} as BotEditorForm;
  function Host() {
    const [value, setValue] = useState<BotEditorForm | null>({
      history_scope: "none", history_scope_override: false, session_memory_continuity: false, requires_memory: true,
    } as BotEditorForm);
    form = value!;
    return <Rows form={value!} setForm={setValue} botName="Sample" isAgent={false} />;
  }
  const scopeRow = () => host.querySelector('[data-context-key="history_scope"]')!;
  const mark = () => scopeRow().querySelector('[role="img"]')?.getAttribute("aria-label");
  const select = () => scopeRow().querySelector("select") as HTMLSelectElement;

  globalScope = "summaries";
  await act(async () => root.render(<Host />));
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

  await act(async () => (host.querySelector('[role="switch"]') as HTMLButtonElement).click());
  assert.equal(form.requires_memory, false);
});

test("the note says nothing is carried when a chat bot's switch is off, and agents ignore that switch", async (t) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); globalSwitch = undefined; });
  const note = async (form: Partial<BotEditorForm>, isAgent: boolean) => {
    await act(async () => root.render(<Rows form={form as BotEditorForm} setForm={() => {}} botName="Sample" isAgent={isAgent} />));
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
