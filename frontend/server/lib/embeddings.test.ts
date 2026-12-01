// Unit tests for the embedding client (TASK-417).
//
// Mocks global fetch — no network. Run with:
//   node --import tsx --test server/lib/embeddings.test.ts

import assert from "node:assert/strict";
import test, { beforeEach, afterEach } from "node:test";

import { embedTexts, embedHealth, EMBED_DIM } from "./embeddings";

const realFetch = globalThis.fetch;
let calls: number;

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  calls = 0;
  globalThis.fetch = (async (input: any, init?: any) => {
    calls += 1;
    return handler(String(input), init);
  }) as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  calls = 0;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("embedTexts returns a single-item batch on a well-formed 200", async () => {
  const vec = Array.from({ length: EMBED_DIM }, (_, i) => i / 1000);
  mockFetch(() => jsonResponse({ embeddings: [vec] }));
  const out = await embedTexts(["hello"]);
  assert.deepEqual(out, [vec]);
  assert.equal(calls, 1);
});

test("embedTexts preserves order and count", async () => {
  mockFetch(() => jsonResponse({ embeddings: [[1], [2], [3]] }));
  const out = await embedTexts(["a", "b", "c"]);
  assert.deepEqual(out, [[1], [2], [3]]);
});

test("empty input short-circuits with no fetch", async () => {
  mockFetch(() => jsonResponse({ embeddings: [] }));
  const out = await embedTexts([]);
  assert.deepEqual(out, []);
  assert.equal(calls, 0);
});

test("malformed 200 (wrong vector count) returns null without retry", async () => {
  mockFetch(() => jsonResponse({ embeddings: [[1]] })); // 1 vector for 2 texts
  const out = await embedTexts(["a", "b"]);
  assert.equal(out, null);
  assert.equal(calls, 1, "wrong-shape 200 must not retry");
});

test("5xx retries up to MAX_ATTEMPTS then returns null", async () => {
  mockFetch(() => jsonResponse({ error: "boom" }, 503));
  const out = await embedTexts(["x"]);
  assert.equal(out, null);
  assert.equal(calls, 2, "transient 5xx should retry once");
});

test("4xx (not 408/429) returns null without retry", async () => {
  mockFetch(() => jsonResponse({ error: "bad" }, 400));
  const out = await embedTexts(["x"]);
  assert.equal(out, null);
  assert.equal(calls, 1, "client error must not retry");
});

test("connect error retries then returns null", async () => {
  mockFetch(() => {
    throw new Error("ECONNREFUSED");
  });
  const out = await embedTexts(["x"]);
  assert.equal(out, null);
  assert.equal(calls, 2);
});

test("embedHealth parses ok/model/dim", async () => {
  mockFetch(() => jsonResponse({ ok: true, model: "all-MiniLM-L6-v2", dim: 384 }));
  const h = await embedHealth();
  assert.deepEqual(h, { ok: true, model: "all-MiniLM-L6-v2", dim: 384 });
});

test("embedHealth reports not-ok on failure", async () => {
  mockFetch(() => {
    throw new Error("down");
  });
  const h = await embedHealth();
  assert.equal(h.ok, false);
});
