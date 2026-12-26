import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import JobConfiguration from "./JobConfiguration";
import type { JobConfigurationValue } from "./jobConfigurationDraft";
import { ViewportOverlay } from "@/lib/ui";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const job: JobConfigurationValue = {
  id: "fixture/job one", enabled: true, interval_minutes: 5,
  parameter_schema: { type: "object", properties: {
    threshold: { type: "integer", title: "Threshold", default: 100, minimum: 1 },
    mode: { type: "string", title: "Mode", enum: ["normal", "quiet"] },
  } },
  parameters: { threshold: 200, mode: "normal", unknown: { preserved: true } },
};
const DOMEvent = window.Event as unknown as typeof Event;
const DOMKeyboardEvent = window.KeyboardEvent as unknown as typeof KeyboardEvent;
const DOMMouseEvent = window.MouseEvent as unknown as typeof MouseEvent;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
async function click(element: HTMLElement) {
  await act(async () => { element.focus(); element.click(); });
}
async function change(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new DOMEvent("input", { bubbles: true }));
  });
}
function pressAndClick(start: HTMLElement, end = start) {
  start.dispatchEvent(new DOMMouseEvent("mousedown", { bubbles: true }));
  end.click();
}
function key(element: Element, key: string, shiftKey = false) {
  const event = new DOMKeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  element.dispatchEvent(event);
  return event;
}
async function mount(initial = job) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidations: unknown[] = [];
  client.invalidateQueries = async (filters) => { invalidations.push(filters?.queryKey); };
  let current = initial;
  let nested = false;
  const render = async () => act(async () => root.render(<QueryClientProvider client={client}>
    <JobConfiguration job={current} />
    {nested ? <ViewportOverlay onClose={() => { nested = false; void render(); }} role="dialog" aria-modal="true" aria-label="Nested widget"><button>Nested action</button></ViewportOverlay> : null}
  </QueryClientProvider>));
  await render();
  const trigger = () => host.querySelector<HTMLButtonElement>("[data-edit-job]")!;
  const dialog = () => document.querySelector<HTMLElement>(`[role="dialog"][aria-label="Edit job settings: ${job.id}"]`);
  const button = (text: string) => Array.from(dialog()!.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent === text)!;
  return {
    host, trigger, dialog, button, invalidations,
    field: (name: string) => dialog()!.querySelector<HTMLInputElement>(`[name="${name}"]`)!,
    open: () => click(trigger()),
    submit: () => act(async () => { dialog()!.querySelector("form")!.dispatchEvent(new DOMEvent("submit", { bubbles: true, cancelable: true })); }),
    poll: async (value: JobConfigurationValue) => { current = value; await render(); },
    nested: async () => { nested = true; await render(); },
    cleanup: async () => { await act(async () => root.unmount()); client.clear(); host.remove(); },
  };
}

test("one portaled editor, stable trigger, clean dismissal and footer linked to the real form; no opening writes", async t => {
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (...args: unknown[]) => { writes.push(args); return new Response(); });
  const ui = await mount();
  try {
    assert.ok(ui.host.querySelector("form") === null);
    const trigger = ui.trigger();
    for (const action of ["Escape", "Close", "Backdrop"]) {
      await ui.open();
      const dialog = ui.dialog()!;
      assert.ok(dialog);
      assert.ok(ui.trigger() === trigger);
      assert.equal(ui.host.contains(dialog), false);
      assert.equal(document.querySelectorAll("form").length, 1);
      assert.equal(document.querySelectorAll('[name="interval_minutes"]').length, 1);
      assert.equal(dialog.getAttribute("aria-modal"), "true");
      assert.ok(ui.button("Save changes").form === dialog.querySelector("form"));
      assert.equal(ui.button("Save changes").disabled, true);
      await ui.submit();
      if (action === "Escape") await act(async () => { key(ui.field("enabled"), "Escape"); });
      if (action === "Close") await click(ui.button("Close"));
      if (action === "Backdrop") {
        // The dialog role now labels the panel inside the backdrop.
        const backdrop = dialog.parentElement!;
        await act(async () => { pressAndClick(dialog, backdrop); });
        assert.ok(ui.dialog() === dialog, "a press starting inside the panel must not dismiss it");
        await act(async () => { pressAndClick(backdrop); });
      }
      assert.ok(ui.dialog() ===null);
      assert.ok(document.activeElement ===trigger);
    }
    assert.deepEqual(writes, []);
  } finally { await ui.cleanup(); }
});

test("dirty dismissal asks visibly, Escape/Keep editing retains draft, explicit Cancel discards; reopen takes fresh polling data", async () => {
  const ui = await mount();
  try {
    await ui.open();
    await change(ui.field("interval_minutes"), "20");
    await ui.poll({ ...job, interval_minutes: 30, parameters: { threshold: 999, mode: "quiet" } });
    assert.equal(ui.field("interval_minutes").value, "20");
    assert.equal(ui.field("parameters.threshold").value, "200");
    await act(async () => { key(ui.field("interval_minutes"), "Escape"); });
    assert.match(ui.dialog()!.textContent!, /Discard unsaved job settings/);
    assert.ok(document.activeElement ===ui.button("Keep editing"));
    await act(async () => { key(ui.button("Keep editing"), "Escape"); });
    assert.doesNotMatch(ui.dialog()!.textContent!, /Discard unsaved job settings/);
    assert.equal(ui.field("interval_minutes").value, "20");
    await click(ui.button("Close"));
    await click(ui.button("Keep editing"));
    assert.equal(ui.field("interval_minutes").value, "20");
    await click(ui.button("Cancel"));
    assert.ok(ui.dialog() ===null);
    await ui.open();
    assert.equal(ui.field("interval_minutes").value, "30");
    assert.equal(ui.field("parameters.threshold").value, "999");
    await change(ui.field("interval_minutes"), "40");
    const backdrop = ui.dialog()!.parentElement!;
    await act(async () => { pressAndClick(backdrop); });
    assert.match(ui.dialog()!.textContent!, /Discard unsaved job settings/);
    await click(ui.button("Discard changes"));
    assert.ok(ui.dialog() ===null);
    assert.ok(document.activeElement ===ui.trigger());
  } finally { await ui.cleanup(); }
});

test("keyboard Tab cycles over header/body/footer; consumed Escape and topmost overlays do not close the editor", async () => {
  const ui = await mount();
  try {
    await ui.open();
    const close = ui.button("Close"), cancel = ui.button("Cancel");
    await act(async () => { cancel.focus(); const event = key(cancel, "Tab"); assert.equal(event.defaultPrevented, true); });
    assert.ok(document.activeElement ===close);
    await act(async () => { close.focus(); key(close, "Tab", true); });
    assert.ok(document.activeElement ===cancel);
    const field = ui.field("parameters.mode");
    const consume = (event: Event) => event.preventDefault();
    field.addEventListener("keydown", consume, { once: true });
    await act(async () => { key(field, "Escape"); });
    assert.ok(ui.dialog());
    await ui.nested();
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 2);
    await act(async () => { key(document.querySelector('[aria-label="Nested widget"] button')!, "Escape"); });
    assert.ok(ui.dialog());
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
  } finally { await ui.cleanup(); }
});

test("partial PATCH uses stable edit baseline and encoded ID, preserves unknown parameters, invalidates both queries and returns focus", async t => {
  const writes: { url: unknown; options?: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown, options?: RequestInit) => { writes.push({ url, options }); return new Response(null, { status: 204 }); });
  const ui = await mount();
  try {
    await ui.open();
    await change(ui.field("parameters.threshold"), "250");
    await ui.poll({ ...job, interval_minutes: 30, parameters: { threshold: 900 } });
    await ui.submit(); await settle();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].url, "/api/chat/proxy/v1/jobs/fixture%2Fjob%20one");
    assert.equal(writes[0].options?.method, "PATCH");
    assert.deepEqual(JSON.parse(String(writes[0].options?.body)), { parameters: { threshold: 250 } });
    assert.deepEqual(ui.invalidations, [["settings-automation", "jobs"]]);
    assert.ok(ui.dialog() ===null);
    assert.match(ui.host.textContent!, /Job settings saved. Changes apply to future runs/);
    assert.ok(document.activeElement ===ui.trigger());
  } finally { await ui.cleanup(); }
});

test("pending save blocks repeated submit and every dismissal path, then a failed save retains fields/error and can retry", async t => {
  let complete!: (response: Response) => void;
  const responses: unknown[] = [];
  t.mock.method(globalThis, "fetch", (...args: unknown[]) => { responses.push(args); return new Promise<Response>(resolve => { complete = resolve; }); });
  const ui = await mount();
  try {
    await ui.open();
    await change(ui.field("interval_minutes"), "15");
    await act(async () => {
      const form = ui.dialog()!.querySelector("form")!;
      const cancel = ui.button("Cancel");
      form.dispatchEvent(new DOMEvent("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new DOMEvent("submit", { bubbles: true, cancelable: true }));
      cancel.click(); // even before mutation's pending render must not dismiss
      ui.button("Close").click();
    });
    await settle();
    assert.equal(responses.length, 1);
    assert.equal(ui.button("Saving…").disabled, true);
    assert.equal(ui.button("Cancel").disabled, true);
    assert.equal(ui.button("Close").disabled, true);
    assert.equal(ui.field("interval_minutes").disabled, true);
    const dialog = ui.dialog()!;
    await act(async () => { key(dialog, "Escape"); pressAndClick(dialog.parentElement!); });
    assert.ok(ui.dialog() ===dialog);
    await act(async () => complete(Response.json({ detail: "Try again later" }, { status: 503 })));
    await settle();
    assert.equal(ui.field("interval_minutes").value, "15");
    assert.match(ui.dialog()!.textContent!, /Try again later/);
    assert.ok(document.activeElement ===ui.dialog()!.querySelector("[data-save-error]"));
    await ui.submit(); await settle();
    assert.equal(responses.length, 2);
    await act(async () => complete(new Response(null, { status: 204 }))); await settle();
    assert.ok(ui.dialog() ===null);
  } finally { complete?.(new Response(null, { status: 204 })); await ui.cleanup(); }
});

test("client and server field validation focuses first invalid control and keeps failed draft", async t => {
  let writes = 0;
  t.mock.method(globalThis, "fetch", async () => { writes++; return Response.json({ detail: [{ loc: ["body", "parameters", "threshold"], msg: "Threshold disallowed" }] }, { status: 422 }); });
  const ui = await mount();
  try {
    await ui.open();
    await change(ui.field("interval_minutes"), "0");
    await ui.submit(); await settle();
    assert.equal(writes, 0);
    assert.ok(document.activeElement ===ui.field("interval_minutes"));
    assert.equal(ui.field("interval_minutes").getAttribute("aria-invalid"), "true");
    await change(ui.field("interval_minutes"), "5");
    await change(ui.field("parameters.threshold"), "250");
    await ui.submit(); await settle();
    assert.equal(writes, 1);
    assert.ok(document.activeElement ===ui.field("parameters.threshold"));
    assert.equal(ui.field("parameters.threshold").value, "250");
    assert.match(ui.dialog()!.textContent!, /Threshold disallowed/);
  } finally { await ui.cleanup(); }
});

for (const [name, value] of [
  ["legacy", { ...job, parameter_schema: null, parameters: null }],
  ["unvalidated defaults", { ...job, parameters: null, stored_parameters: { threshold: -3, unknown: "preserve" }, configuration_error: "Invalid threshold" }],
] as const) test(`${name}: no-op never writes and enablement-only save never sends parameters or cadence`, async t => {
  const payloads: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, options?: RequestInit) => { payloads.push(JSON.parse(String(options?.body))); return new Response(null, { status: 204 }); });
  const ui = await mount(value);
  try {
    await ui.open();
    await ui.submit();
    assert.deepEqual(payloads, []);
    await click(ui.field("enabled"));
    await ui.submit(); await settle();
    assert.deepEqual(payloads, [{ enabled: false }]);
    assert.ok(ui.dialog() ===null);
  } finally { await ui.cleanup(); }
});
