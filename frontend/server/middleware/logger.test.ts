import { requestIdStore } from "../lib/requestIdStore";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { formatRequestLine, isQuietPath, requestLogger, resolveRequestId } from "./logger";

function capture(fn: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  return fn().then(
    () => ((console.log = orig), lines),
    (e) => {
      console.log = orig;
      throw e;
    },
  );
}

function app() {
  const a = new Hono();
  a.use("*", requestLogger);
  a.get("/api/health/live", (c) => c.text("ok"));
  a.get("/api/notifications", (c) => c.text("down", 503));
  a.post("/api/tasks/tasks", (c) => c.text("made", 201));
  a.get("/api/things", (c) => c.json({ req: requestIdStore.getStore() }));
  return a;
}

test("format is one UTC-ms logfmt line without colour codes", () => {
  const line = formatRequestLine("GET", "/api/a b", 404, 3.14159, "r1", new Date("2026-11-14T04:00:00.123Z"));
  assert.equal(line, '2026-11-14T04:00:00.123Z WARN hono http method=GET path="/api/a b" status=404 ms=3.1 req=r1');
  assert.ok(!line.includes("\u001b"));
});

test("successful polling requests are silent, failures and other paths are logged", async () => {
  const a = app();
  const lines = await capture(async () => {
    await a.request("/api/health/live");
    await a.request("/api/notifications");
    await a.request("/api/things");
    await a.request("/api/tasks/tasks", { method: "POST" });
  });
  assert.equal(lines.length, 3);
  assert.match(lines[2], / INFO hono http method=POST path=\/api\/tasks\/tasks status=201 /);
  assert.match(lines[0], / ERROR hono http method=GET path=\/api\/notifications status=503 /);
  assert.match(lines[1], / INFO hono http method=GET path=\/api\/things status=200 ms=[\d.]+ req=\S+$/);
});

test("a read the browser cancelled is not a server error; real failures still are", async () => {
  const a = new Hono();
  a.use("*", requestLogger);
  a.all("/api/gone", (c) => c.text("unavailable", 502));
  a.get("/api/bug", (c) => c.text("broken", 500));
  const signal = AbortSignal.abort();
  const lines = await capture(async () => {
    await a.request("/api/gone", { signal });
    await a.request("/api/gone");
    await a.request("/api/gone", { method: "POST", signal });
    await a.request("/api/bug", { signal });
  });
  assert.match(lines[0], / INFO hono http method=GET path=\/api\/gone status=499 /);
  assert.match(lines[1], / ERROR hono http method=GET path=\/api\/gone status=502 /);
  assert.match(lines[2], / ERROR hono http method=POST path=\/api\/gone status=502 /);
  assert.match(lines[3], / ERROR hono http method=GET path=\/api\/bug status=500 /);
});

test("request id is honoured, echoed and exposed to handlers; bad ids are replaced", async () => {
  const a = app();
  await capture(async () => {
    const res = await a.request("/api/things", { headers: { "X-Request-ID": "abc-123" } });
    assert.equal(res.headers.get("X-Request-ID"), "abc-123");
    assert.deepEqual(await res.json(), { req: "abc-123" });
  });
  assert.notEqual(resolveRequestId("bad id\n"), "bad id\n");
  assert.match(resolveRequestId(undefined), /^[0-9a-f-]{36}$/);
  assert.ok(isQuietPath("/assets/app.js"));
  assert.ok(!isQuietPath("/api/tasks/tasks/TASK-1"));
});
