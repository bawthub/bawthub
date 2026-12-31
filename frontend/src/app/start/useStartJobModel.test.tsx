import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { jobsRow } from "./installRows";
import { useStartJobModel } from "./useStartJobModel";

const window = new Window({ url: "http://localhost/start" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

function Row() {
  const jobs = useStartJobModel("sample");
  return <p>{(jobs && jobsRow(jobs, true)?.value) ?? "unknown"}</p>;
}

/** What the row says on an install whose setting is still empty, once the server answered `check`. */
async function rowAfter(t: test.TestContext, check: () => Response) {
  notifyManager.setScheduler(queueMicrotask);
  const { createRoot } = await import("react-dom/client");
  let checks = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    const path = String(url instanceof Request ? url.url : url);
    if (path.includes("/job-model")) { checks += 1; return check(); }
    return Response.json(path.includes("endpoints") ? { endpoints: [] } : { settings: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });
  await act(async () => root.render(<QueryClientProvider client={client}><Row /></QueryClientProvider>));
  for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((done) => setImmediate(done)); });
  assert.equal(checks, 1, "the server was asked");
  return host.textContent;
}

test("Off is said once the server looked and found no model", async (t) => {
  assert.equal(await rowAfter(t, () => Response.json({})), "Off");
});

test("a failed check says nothing instead of Off", async (t) => {
  assert.equal(await rowAfter(t, () => Response.json({ detail: "unavailable" }, { status: 503 })), "unknown");
});
