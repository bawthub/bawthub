import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { onAppEvent } from "@/lib/appEvents";
import type { StuckHold } from "@/lib/opsApi";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Event: { configurable: true, value: window.Event },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/lib/useAppStore", {
  namedExports: { useAppStore: (pick: (s: { selectedUser: string }) => unknown) => pick({ selectedUser: "operator" }) },
});

const stuck = [{
  job: { id: "j/1", operation: "voice.recreate", state: "timed_out", finished_at: "2026-10-22T11:00:00Z", error_text: "no answer in 600s" },
  held: ["gpu", "house h1"],
}] as unknown as StuckHold[];

test("a finished job's reservation shows in Live holds and is released after a confirm", async () => {
  const { default: HoldsPanel } = await import("./HoldsPanel");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const calls: { url: string; body: unknown }[] = [];
  const replies = [
    new Response(JSON.stringify({ detail: { code: "not_finished", message: "this job is still running" } }), { status: 409 }),
    new Response(JSON.stringify({ job: {}, released: ["gpu", "house h1"] }), { status: 200 }),
  ];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return replies.shift()!;
  }) as typeof fetch;
  let refreshes = 0;
  onAppEvent("approvals:refresh", () => { refreshes += 1; });
  const render = (rows: StuckHold[]) =>
    act(async () => root.render(<MemoryRouter><HoldsPanel holds={[]} stuck={rows} error={null} now={Date.parse("2026-10-22T12:00:00Z")} /></MemoryRouter>));
  const press = async (label: string) => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    assert.ok(button, `no "${label}" button`);
    await act(async () => button.click());
  };
  try {
    await render(stuck);
    assert.match(host.textContent!, /Still holding the GPU and house h1/);
    assert.doesNotMatch(host.textContent!, /No live holds/);
    assert.match(host.textContent!, /no answer in 600s/);
    assert.match(host.querySelector("a")!.getAttribute("href")!, /job=j(\/|%2F)1/);

    await press("Release");
    await press("Keep");
    assert.equal(calls.length, 0);

    await press("Release");
    await press("Confirm release");
    assert.match(host.textContent!, /Not released: this job is still running/);
    assert.equal(refreshes, 0);

    await press("Release");
    await press("Confirm release");
    assert.deepEqual(calls[1], { url: "/api/chat/proxy/v1/ops/jobs/j%2F1/release-holds", body: { actor: "operator" } });
    assert.equal(refreshes, 1);

    await render([]);
    assert.match(host.textContent!, /No live holds\./);
    assert.match(host.textContent!, /Released the GPU and house h1\./);
  } finally {
    globalThis.fetch = originalFetch;
    await act(async () => root.unmount());
    host.remove();
    await window.happyDOM.abort();
  }
});
