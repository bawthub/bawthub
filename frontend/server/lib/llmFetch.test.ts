import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Hono } from "hono";
import { BACKEND_UNAVAILABLE } from "@/lib/backendUnavailable";
import { requestLogger } from "../middleware/logger";
import { llmFetch, llmUnavailable } from "./llmFetch";

const app = new Hono();
app.use("*", requestLogger);
app.all("/call", async (c) => {
  try {
    const upstream = await llmFetch(c, "http://llm.test/v1/x", { method: c.req.method, timeoutMs: 20 });
    return c.json(await upstream.json());
  } catch (err) {
    return llmUnavailable(c, err, { ok: false });
  }
});

/** A server that accepts the call and never answers. */
const silent = (_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  // AbortSignal.timeout doesn't keep the process alive by itself.
  const hold = setInterval(() => {}, 1_000);
  init?.signal?.addEventListener("abort", () => { clearInterval(hold); reject(init.signal!.reason as Error); }, { once: true });
});

test("the request id goes along, and a silent backend becomes one logged 503", async () => {
  let sent: Headers | undefined;
  const fetchMock = mock.method(globalThis, "fetch", (url: unknown, init?: RequestInit) => {
    sent = new Headers(init?.headers);
    return silent(url, init);
  });
  const warn = mock.method(console, "warn", () => {});
  try {
    const res = await app.request("/call", { headers: { "x-request-id": "req-1" } });
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "Backend unavailable", ok: false, code: BACKEND_UNAVAILABLE });
    assert.equal(sent?.get("x-request-id"), "req-1");
    assert.match(String(warn.mock.calls[0].arguments[0]), /GET \/call failed: TimeoutError.*req=req-1/);
  } finally {
    fetchMock.mock.restore();
    warn.mock.restore();
  }
});

test("a browser that leaves cancels a read but not a write", async () => {
  const signals: Record<string, AbortSignal | null | undefined> = {};
  const fetchMock = mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    signals[init?.method ?? "GET"] = init?.signal;
    return Response.json({});
  });
  try {
    for (const method of ["GET", "POST"]) {
      const leave = new AbortController();
      await app.request("/call", { method, signal: leave.signal });
      leave.abort();
    }
    assert.equal(signals.GET?.aborted, true);
    assert.equal(signals.POST?.aborted, false);
  } finally {
    fetchMock.mock.restore();
  }
});
