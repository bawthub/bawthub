import { strict as assert } from "node:assert";
import { test } from "node:test";
import { fetchPendingApprovals, fetchPendingQuestions } from "./attentionQueueFetch";

const json = (value: unknown) => new Response(JSON.stringify(value), {
  headers: { "content-type": "application/json" },
});

test("approvals page across bots and ignore out-of-scope rows", async () => {
  const original = globalThis.fetch;
  const offsets: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    offsets.push(url.searchParams.get("offset")!);
    const offset = Number(url.searchParams.get("offset"));
    return json(offset === 0
      ? { requests: Array.from({ length: 200 }, (_, i) => ({ id: `a${i}`, bot_id: "alpha", status: "pending" })), total: 202 }
      : { requests: [
        { id: "b", bot_id: "beta", status: "pending" },
        { id: "outside", bot_id: "other", status: "pending" },
      ], total: 202 });
  };
  try {
    const rows = await fetchPendingApprovals(["alpha", "beta"]);
    assert.deepEqual(offsets, ["0", "200"]);
    assert.equal(rows.length, 201);
    assert.equal(rows.at(-1)?.id, "b");
  } finally {
    globalThis.fetch = original;
  }
});

test("questions fetch once normally and fall back per bot at the global cap", async () => {
  const original = globalThis.fetch;
  const requested: string[] = [];
  let atCap = false;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    requested.push(url.searchParams.get("botId") ?? "global");
    const botId = url.searchParams.get("botId");
    if (!botId && atCap) {
      return json({ data: Array.from({ length: 200 }, (_, i) => ({ tool_use_id: `g${i}`, bot_id: "alpha", user_id: "operator", status: "awaiting" })) });
    }
    return json({ data: [{ tool_use_id: botId ?? "q", bot_id: botId ?? "alpha", user_id: "operator", status: "awaiting" }] });
  };
  try {
    assert.equal((await fetchPendingQuestions(["alpha", "beta"], "operator")).length, 1);
    assert.deepEqual(requested, ["global"]);
    atCap = true;
    const rows = await fetchPendingQuestions(["alpha", "beta"], "operator");
    assert.deepEqual(requested, ["global", "global", "alpha", "beta"]);
    assert.deepEqual(rows.map((row) => row.bot_id), ["alpha", "beta"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("a question held live inside its turn is still open after a reload", async (t) => {
  t.mock.method(globalThis, "fetch", async () => json({ data: ["awaiting", "awaiting_live", "answered"].map((status) => (
    { tool_use_id: status, bot_id: "alpha", user_id: "operator", status })) }));
  const rows = await fetchPendingQuestions(["alpha"], "operator");
  assert.deepEqual(rows.map((row) => row.status), ["awaiting", "awaiting_live"]);
});
