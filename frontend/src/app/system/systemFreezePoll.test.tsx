import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { AppEnv } from "../../../server/lib/env";
import { createAdminGatesClient } from "../../../server/lib/auth/adminGates";
import { setRequestUser } from "../../../server/lib/identity/requestUser";
import { createSystemFreezeRoutes } from "../../../server/routes/system-freeze";
import { fetchNotifierSettled, installGlobalFetchNotifier } from "../notifications/installGlobalFetchNotifier";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { currentFreezeStatus, systemFreezeQueryOptions } from "@/lib/systemFreezeApi";
import { SystemFreezeRowView } from "./SystemFreezeRow";

// The whole poll path (TASK-1233): llm-bawt → BawtHub route → browser fetch
// with the global notifier installed → the real status query → banner. A
// failing status poll must never toast and never show a banner, including a
// freeze the last good poll reported.

type Upstream = () => Promise<Response>;

function bawthub(upstream: { current: Upstream }) {
  const gates = createAdminGatesClient({
    fetch: async () => upstream.current(),
    baseUrl: async () => "http://llm.test",
    token: () => "fixture-service-token-0123456789abcdef",
  });
  const app = new Hono<AppEnv>();
  app.use("/api/*", async (c, next) => {
    setRequestUser(c, { id: "someone", via: "picker", email: null });
    await next();
  });
  app.route("/", createSystemFreezeRoutes({ gates }));
  return app;
}

const FROZEN_UPSTREAM = {
  frozen: true,
  max_ttl_seconds: 43_200,
  freezes: [{
    gate_id: 7, actor: "operator-1", reason: "deploy window", scope: { all_agents: true },
    created_at: "2026-10-26T12:00:00+00:00", expires_at: "2026-10-26T12:05:00+00:00",
  }],
};

test("the status poll never toasts or shows a banner: gates 404, frozen then 500, then a network error; a frozen send never toasts", async () => {
  const upstream: { current: Upstream } = { current: async () => new Response("Not Found", { status: 404 }) };
  const app = bawthub(upstream);
  let browserOffline = false;
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const fakeWindow = {
    location: { origin: "https://app.example.test", reload: () => assert.fail("no reload") },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url === "/api/chat/auth") {
        // A slow SSO probe: a toast raised after it would land long after a 0ms tick.
        await new Promise((resolve) => setTimeout(resolve, 20));
        return Response.json({ entity_id: "someone" }); // not an SSO expiry
      }
      if (browserOffline) throw new TypeError("Load failed");
      if (url === "/api/chat") return Response.json({ detail: "system_frozen: deploy window" }, { status: 503 });
      return app.request(url, init);
    },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: fakeWindow });
  const client = new QueryClient();
  // The banner's own query options, refetched by hand: no fetch on subscribe.
  assert.equal("refetchInterval" in systemFreezeQueryOptions, false, "freeze status never polls (TASK-1184)");
  const observer = new QueryObserver(client, { ...systemFreezeQueryOptions, enabled: false });
  const unsubscribe = observer.subscribe(() => {});
  try {
    installGlobalFetchNotifier();
    globalThis.fetch = window.fetch; // what the client module calls
    const toasts = () => useNotificationStore.getState().notifications;
    const poll = async () => {
      const result = await observer.refetch();
      await fetchNotifierSettled();
      return result;
    };
    const banner = (result: Parameters<typeof currentFreezeStatus>[0]) => renderToStaticMarkup(
      <MemoryRouter><SystemFreezeRowView status={currentFreezeStatus(result)} /></MemoryRouter>,
    );

    // 404: an llm-bawt without gates is simply not frozen.
    const old = await poll();
    assert.deepEqual(old.data, { frozen: false, freezes: [], supported: false, maxTtlSeconds: null, canManage: false, signInAt: null });
    assert.equal(banner(old), "");

    // A good poll shows the freeze...
    upstream.current = async () => Response.json(FROZEN_UPSTREAM);
    assert.match(banner(await poll()), /System frozen/);

    // ...and a failed one hides it, though React Query keeps the old data.
    upstream.current = async () => Response.json({ detail: "boom" }, { status: 500 });
    const failed = await poll();
    assert.equal(failed.status, "error");
    assert.match(String(failed.error), /freeze service is unavailable/);
    assert.equal(failed.data?.frozen, true, "React Query retains the last good data");
    assert.equal(banner(failed), "");

    // llm-bawt unreachable, then the browser offline.
    upstream.current = async () => { throw new TypeError("fetch failed"); };
    const unreachable = await poll();
    assert.match(String(unreachable.error), /freeze service is unavailable/);
    assert.equal(banner(unreachable), "");
    browserOffline = true;
    const offline = await poll();
    assert.match(String(offline.error), /Couldn't reach BawtHub/);
    assert.equal(banner(offline), "");

    assert.deepEqual(toasts(), []);

    // A chat send refused by a freeze is chat's plain state, not a server error.
    browserOffline = false;
    assert.equal((await window.fetch("/api/chat", { method: "POST" })).status, 503);
    await fetchNotifierSettled();
    assert.deepEqual(toasts(), []);

    // The same 5xx from a request the user made still toasts.
    upstream.current = async () => Response.json({ detail: "boom" }, { status: 500 });
    assert.equal((await window.fetch("/api/system/freeze")).status, 503);
    await fetchNotifierSettled();
    assert.equal(toasts().length, 1);
    assert.equal(toasts()[0].title, "Server error (503)");
  } finally {
    unsubscribe();
    client.clear();
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }
});
