import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import RefineButton from "./RefineButton";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
});
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

async function mount(element: React.ReactElement) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(element));
  return { host, root, cleanup: async () => {
    await act(async () => root.unmount());
    host.remove();
  } };
}

function trigger(host: HTMLElement, selector: string) {
  const button = host.querySelector<HTMLButtonElement>(selector);
  assert.ok(button, `Missing button ${selector}`);
  button.click();
}

function edit(host: HTMLElement, value: string) {
  const textarea = host.querySelector<HTMLTextAreaElement>("textarea");
  assert.ok(textarea);
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  assert.ok(setter);
  setter.call(textarea, value);
  textarea.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  textarea.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

test("composer reloads registry default on each open and keeps an edited instruction", async () => {
  const originalFetch = globalThis.fetch;
  const loaded: string[] = [];
  let lookups = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.match(url, /refine\.default_instruction/);
    lookups++;
    return Response.json({ body: `Default ${lookups}` });
  };
  const ui = await mount(<RefineButton text="draft" editableInstruction onRefined={() => {}} onInstructionLoaded={() => loaded.push("loaded")} />);
  try {
    await act(async () => trigger(ui.host, "button[aria-expanded]"));
    assert.equal(ui.host.querySelector("textarea")?.value, "Default 1");
    await act(async () => trigger(ui.host, "button[aria-label=Close]"));
    await act(async () => trigger(ui.host, "button[aria-expanded]"));
    assert.equal(ui.host.querySelector("textarea")?.value, "Default 2");
    await act(async () => edit(ui.host, "My changes"));
    assert.equal(ui.host.querySelector("textarea")?.value, "My changes");
    await act(async () => trigger(ui.host, "button[aria-label=Close]"));
    await act(async () => trigger(ui.host, "button[aria-expanded]"));
    assert.equal(ui.host.querySelector("textarea")?.value, "My changes");
    assert.equal(lookups, 3);
    assert.equal(loaded.length, 3);
  } finally { await ui.cleanup(); globalThis.fetch = originalFetch; }
});

test("clearing a custom draft restores live default updates on later opens", async () => {
  const originalFetch = globalThis.fetch;
  let lookups = 0;
  globalThis.fetch = async (input) => {
    assert.match(String(input), /refine\.default_instruction/);
    return Response.json({ body: `Default ${++lookups}` });
  };
  const ui = await mount(<RefineButton text="draft" editableInstruction onRefined={() => {}} />);
  try {
    await act(async () => trigger(ui.host, "button[aria-expanded]"));
    await act(async () => edit(ui.host, "My changes"));
    await act(async () => edit(ui.host, " "));
    await act(async () => trigger(ui.host, "button[aria-label=Close]"));
    await act(async () => trigger(ui.host, "button[aria-expanded]"));
    assert.equal(ui.host.querySelector("textarea")?.value, "Default 2");
    await act(async () => trigger(ui.host, "button[aria-label=Close]"));
    await act(async () => trigger(ui.host, "button[aria-expanded]"));
    assert.equal(ui.host.querySelector("textarea")?.value, "Default 3");
    assert.equal(lookups, 3);
  } finally { await ui.cleanup(); globalThis.fetch = originalFetch; }
});

test("missing registry instruction exposes an error and cannot invoke completion", async () => {
  const originalFetch = globalThis.fetch;
  const errors: string[] = [];
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return Response.json({ detail: "not found" }, { status: 404 });
  };
  const ui = await mount(<RefineButton text="draft" editableInstruction onRefined={() => {}} onError={(message) => errors.push(message)} />);
  try {
    await act(async () => trigger(ui.host, "button[aria-expanded]"));
    assert.ok(ui.host.querySelector("textarea") === null);
    assert.match(ui.host.querySelector('[role="alert"]')?.textContent ?? "", /unavailable \(404\)/);
    assert.equal(errors.length, 1);
    assert.equal(requests.length, 1);
    assert.doesNotMatch(requests[0], /llm\/complete/);
  } finally { await ui.cleanup(); globalThis.fetch = originalFetch; }
});

test("unmount aborts an in-flight instruction lookup without applying its result", async () => {
  const pending = deferred<string>();
  const signals: AbortSignal[] = [];
  const loaded: string[] = [];
  const errors: string[] = [];
  const ui = await mount(<RefineButton text="draft" editableInstruction
    instructionLoader={(signal) => { signals.push(signal); return pending.promise; }}
    onRefined={() => {}} onInstructionLoaded={() => loaded.push("loaded")}
    onError={(message) => errors.push(message)} />);
  await act(async () => trigger(ui.host, "button[aria-expanded]"));
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  await ui.cleanup();
  assert.equal(signals[0].aborted, true);
  await act(async () => pending.resolve("late result"));
  assert.deepEqual(loaded, []);
  assert.deepEqual(errors, []);
});

test("blank drafts cannot submit, and unmount ignores late model results", async () => {
  const originalFetch = globalThis.fetch;
  const pending = deferred<Response>();
  const refined: string[] = [];
  const errors: string[] = [];
  let completionSignal: AbortSignal | undefined;
  let completions = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("refine.system_guard")) return Response.json({ body: "guard" });
    if (url.includes("refine.user_frame")) return Response.json({ body: "{instruction}; {text_json}" });
    assert.match(url, /llm\/complete/);
    completions++;
    completionSignal = init?.signal ?? undefined;
    return pending.promise;
  };
  const ui = await mount(<RefineButton text="draft" editableInstruction
    instructionLoader={async () => "Default"} onRefined={(text) => refined.push(text)}
    onError={(message) => errors.push(message)} />);
  try {
    await act(async () => trigger(ui.host, "button[aria-expanded]"));
    await act(async () => edit(ui.host, " "));
    const submit = [...ui.host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Refine" && !button.hasAttribute("aria-expanded"));
    assert.ok(submit);
    assert.equal(submit.disabled, true);
    await act(async () => submit.click());
    assert.equal(completions, 0);
    await act(async () => edit(ui.host, "Make concise"));
    await act(async () => submit.click());
    assert.equal(completions, 1);
    assert.equal(completionSignal?.aborted, false);
    await ui.cleanup();
    assert.equal(completionSignal?.aborted, true);
    await act(async () => pending.resolve(Response.json({ content: "late result" })));
    assert.deepEqual(refined, []);
    assert.deepEqual(errors, []);
  } finally { globalThis.fetch = originalFetch; }
});
