// TASK-4434: proposed catalog edits are an admin-only read. Someone who isn't
// an admin must not ask for them on every page and be refused.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/tasks" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  Event: { configurable: true, value: window.Event },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("./useCrossBotApprovalsHydration", { namedExports: { useCrossBotApprovalsHydration: () => {} } });
mock.module("./notificationFeedStore", { namedExports: { useNotificationFeedSync: () => {} } });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [] }), isAgentBot: () => false } });
let refresh = () => {};
mock.module("@/lib/notifications/liveRefresh", { namedExports: { useLiveRefresh: (run: () => void) => { refresh = run; } } });

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

/** How often the batches were asked for: before the admin check answers, after it, and after a live change. */
async function reads(t: { mock: typeof mock }, answer: () => Response) {
  let asked = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    if (String(url).includes("/api/admin-access")) { await held; return answer(); }
    if (String(url).includes("/ops/catalog-proposals")) asked += 1;
    return Response.json({ batches: [] });
  });
  const { default: Sync } = await import("./PendingApprovalsSync");
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient();
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Sync /></QueryClientProvider>));
    await settle();
    const before = asked;
    release();
    // The answer takes as long as the machine needs; the test's own timeout ends a hang.
    while (client.isFetching()) await settle();
    await settle();
    const after = asked;
    await act(async () => refresh());
    return [before, after, asked];
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
}

test("an admin's batches load once the check answers, and again when one changes", { timeout: 10_000 }, async (t) => {
  assert.deepEqual(await reads(t, () => Response.json({ isAdmin: true })), [0, 1, 2]);
});

test("someone who isn't an admin never asks for the batches", { timeout: 10_000 }, async (t) => {
  assert.deepEqual(await reads(t, () => Response.json({ isAdmin: false })), [0, 0, 0]);
});

test("a failed admin check doesn't hide the batches from an admin", { timeout: 10_000 }, async (t) => {
  assert.deepEqual(await reads(t, () => Response.json({ error: "down" }, { status: 503 })), [0, 1, 2]);
});
