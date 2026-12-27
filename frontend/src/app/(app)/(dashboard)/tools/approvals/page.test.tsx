import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const window = new Window({ url: "http://localhost/ops/approvals" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  localStorage: { configurable: true, value: window.localStorage }, sessionStorage: { configurable: true, value: window.sessionStorage },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const settle = (ms = 25) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

test("until the first good read the page shows either Loading or the error, and catalog edits stay reachable", async (t) => {
  let mode: "fail" | "hold" | "ok" = "fail";
  const held: (() => void)[] = [];
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = String(input);
    if (url.includes("/tool-approval-requests")) {
      if (mode === "fail") return Response.json({ detail: "Requests unavailable" }, { status: 500 });
      if (mode === "hold") await new Promise<void>((resolve) => { held.push(resolve); });
      return Response.json({ requests: [] });
    }
    // The sidebar reads its own two endpoints; they aren't part of this test.
    if (/bot-admin-access|policies\/status/.test(url)) return Response.json({ detail: "Not in this fixture" }, { status: 503 });
    return Response.json({ policies: [], operations: [], jobs: [], decisions: [], holds: [], stuck: [], batches: [], bots: [], data: [] });
  });
  const { default: ApprovalsPage } = await import("./page");
  const { useCatalogProposals } = await import("@/app/notifications/catalogProposals");
  const { emitAppEvent } = await import("@/lib/appEvents");
  const { createRoot } = await import("react-dom/client");
  useCatalogProposals.setState({ loaded: true, error: null, batches: [{
    batch_id: "batch-1", reason: "Raise the fixture timeout", proposed_by: "fixture-bot", items: [],
  }] as never });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const reload = async () => {
    await act(async () => { emitAppEvent("approvals:refresh"); });
    await settle(300); // Live refreshes are batched for 250 ms.
  };
  const approve = () => Array.from(host.querySelectorAll("button")).some((b) => /^Approve/.test(b.textContent ?? ""));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/ops/approvals"]}><ApprovalsPage /></MemoryRouter></QueryClientProvider>));
    await settle(); await settle();
    assert.match(host.textContent!, /Couldn't load approvals: Requests unavailable/);
    assert.doesNotMatch(host.textContent!, /Loading…|No pending requests/);
    assert.ok(approve(), "the waiting catalog edit can be approved after a failed read");

    mode = "hold";
    await reload();
    assert.match(host.textContent!, /Loading…/);
    assert.doesNotMatch(host.textContent!, /Couldn't load approvals|No pending requests/);
    assert.ok(approve(), "and while it loads again");

    mode = "ok";
    await act(async () => { held.splice(0).forEach((release) => release()); });
    await settle();
    assert.match(host.textContent!, /Waiting on you/);
    assert.doesNotMatch(host.textContent!, /Loading…|Couldn't load approvals/);

    mode = "fail";
    await reload();
    assert.match(host.textContent!, /Couldn't load approvals: Requests unavailable/);
    assert.match(host.textContent!, /Waiting on you/, "a failed refresh keeps the last good list");
  } finally {
    await act(async () => root.unmount()); client.clear(); host.remove();
    useCatalogProposals.setState({ batches: [] });
  }
});
