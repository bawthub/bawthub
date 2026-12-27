import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [] }) } });
mock.module("@/lib/bots/useBotIcon", { namedExports: { useBotIcon: () => () => undefined } });
let Page: typeof import("./page").default;
before(async () => {
  Object.assign(globalThis, { getComputedStyle: win.getComputedStyle.bind(win), ResizeObserver: win.ResizeObserver });
  ({ default: Page } = await import("./page"));
});

const entry = { storage: "runtime_setting", applies_to: ["chat"], type: "int", default: 5, group: "Sample", help: "" };
let down = false;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
});

test("TASK-4302: a failed load says so without counts, and a row being edited survives search and a failed refresh", async (t) => {
  notifyManager.setScheduler(queueMicrotask);
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    if (down) return Response.json({ detail: "database is down" }, { status: 500 });
    return String(input).includes("schema")
      ? Response.json({ settings: { sample_limit: { ...entry, label: "Sample limit" }, other_limit: { ...entry, label: "Other limit" } }, groups: ["Sample"] })
      : Response.json({ settings: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  t.after(() => client.clear());
  down = true;
  const { host } = await mountTest(<QueryClientProvider client={client}><MemoryRouter><Page /></MemoryRouter></QueryClientProvider>);
  await settle();
  assert.match(host.textContent!, /Can't load settings: database is down/);
  assert.doesNotMatch(host.querySelector('[role="tablist"]')!.textContent!, /\d/);

  down = false;
  await act(async () => host.querySelector<HTMLElement>('[aria-label="Retry loading settings"]')!.click());
  await settle();
  assert.match(host.textContent!, /Other limit/);
  assert.match(host.querySelector('[role="tablist"]')!.textContent!, /\d/);

  await act(async () => host.querySelector<HTMLElement>('[aria-label="Edit sample_limit"]')!.click());
  const editor = () => host.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
  await type(editor()!, "9");
  await type(host.querySelector<HTMLInputElement>('input[placeholder^="Search"]')!, "nothing like it");
  assert.equal(editor()?.value, "9");
  assert.doesNotMatch(host.textContent!, /Other limit/);

  down = true;
  await act(async () => { await client.invalidateQueries(); });
  await settle();
  assert.match(host.textContent!, /Can't load settings/);
  assert.equal(editor()?.value, "9");
});
