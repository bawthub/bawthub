import assert from "node:assert/strict";
import test from "node:test";

import { fetchTurnLogDetailText } from "./turnLogMessages";
import { fetchTurnDetailModel } from "./turnDetailSnapshot";

type Step = { ok: boolean; body?: unknown } | "throw";
const scope = { botId: "bot", userId: "operator" };

async function withFetch<T>(steps: Step[], run: (calls: () => number) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  let n = 0;
  globalThis.fetch = (async () => {
    const step = steps[Math.min(n++, steps.length - 1)];
    if (step === "throw") throw new Error("network down");
    return { ok: step.ok, json: async () => step.body } as Response;
  }) as typeof fetch;
  try {
    return await run(() => n);
  } finally {
    globalThis.fetch = original;
  }
}

test("turn text: a failed read is not cached; a later success is returned", async () => {
  await withFetch([{ ok: false }, { ok: true, body: { status: "ok", ended_at: "x", response: "final" } }], async (calls) => {
    assert.equal(await fetchTurnLogDetailText("text-fail-then-ok", scope), null);
    assert.equal(await fetchTurnLogDetailText("text-fail-then-ok", scope), "final");
    assert.equal(calls(), 2);
  });
});

test("turn text projection sends both scopes, disables HTTP caching and never falls back to debug", async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), "http://test");
    requests.push(url.pathname);
    assert.equal(url.pathname, "/api/chat/turn-logs/encoded%2Fturn/response");
    assert.equal(url.searchParams.get("bot_id"), scope.botId);
    assert.equal(url.searchParams.get("user_id"), scope.userId);
    assert.equal(init?.cache, "no-store");
    return new Response("missing", { status: 404 });
  };
  try {
    assert.equal(await fetchTurnLogDetailText("encoded/turn", scope), null);
    assert.equal(requests.length, 1);
  } finally { globalThis.fetch = original; }
});

test("terminal response cache is isolated across users and bots", async () => {
  await withFetch([{ ok: true, body: { status: "ok", ended_at: "x", response: "done" } }], async (calls) => {
    const id = "scoped-cache";
    assert.equal(await fetchTurnLogDetailText(id, scope), "done");
    assert.equal(await fetchTurnLogDetailText(id, scope), "done");
    assert.equal(await fetchTurnLogDetailText(id, { ...scope, userId: "other" }), "done");
    assert.equal(await fetchTurnLogDetailText(id, { ...scope, botId: "other" }), "done");
    assert.equal(calls(), 3);
  });
});

test("explicit null ended_at prevents caching even with a terminal-looking status", async () => {
  await withFetch([{ ok: true, body: { status: "ok", ended_at: null, response: "partial" } }], async (calls) => {
    await fetchTurnLogDetailText("ended-null", scope);
    await fetchTurnLogDetailText("ended-null", scope);
    assert.equal(calls(), 2);
  });
});

test("response cache remains bounded at 200 entries", async () => {
  await withFetch([{ ok: true, body: { status: "ok", ended_at: "x", response: "done" } }], async (calls) => {
    for (let i = 0; i < 201; i++) await fetchTurnLogDetailText(`bounded-${i}`, scope);
    await fetchTurnLogDetailText("bounded-0", scope);
    assert.equal(calls(), 202);
  });
});

test("turn text: a thrown read is not cached", async () => {
  await withFetch(["throw", { ok: true, body: { status: "ok", ended_at: "x", response: "final" } }], async () => {
    assert.equal(await fetchTurnLogDetailText("text-throw-then-ok", scope), null);
    assert.equal(await fetchTurnLogDetailText("text-throw-then-ok", scope), "final");
  });
});

test("turn text: a running partial is refreshed once the turn finishes, then cached", async () => {
  await withFetch([
    { ok: true, body: { status: "streaming", ended_at: null, response: "partial" } },
    { ok: true, body: { status: "ok", ended_at: "x", response: "partial and done" } },
  ], async (calls) => {
    assert.equal(await fetchTurnLogDetailText("text-running", scope), "partial");
    assert.equal(await fetchTurnLogDetailText("text-running", scope), "partial and done");
    assert.equal(await fetchTurnLogDetailText("text-running", scope), "partial and done");
    assert.equal(calls(), 2);
  });
});

test("turn snapshot: a failed read is not cached; a later success is returned", async () => {
  await withFetch([{ ok: false }, { ok: true, body: { id: "snap-1", response: "hello" } }], async (calls) => {
    assert.equal(await fetchTurnDetailModel("snap-fail-then-ok", "bot"), null);
    await new Promise((r) => setTimeout(r, 0));
    assert.notEqual(await fetchTurnDetailModel("snap-fail-then-ok", "bot"), null);
    assert.equal(calls(), 2);
  });
});
