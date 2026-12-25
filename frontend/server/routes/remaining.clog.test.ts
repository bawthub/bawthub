import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";

let app: Hono<AppEnv>;
const lines: string[] = [];
const stored: Array<{ userId: string; tag: string; text: string; at: Date }> = [];
let storeFails = false;
let pruned = 0;

before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: { callLogEntry: {
    createMany: async ({ data }: { data: typeof stored }) => {
      if (storeFails) throw new Error("no table");
      stored.push(...data);
    },
    deleteMany: async () => { pruned++; },
  } } } });
  const { remainingRoutes } = await import("./remaining");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    const id = c.req.header("x-test-user");
    if (id) setRequestUser(c, { id, email: null, via: "session" });
    await next();
  });
  app.route("/", remainingRoutes);
  mock.method(console, "error", (...args: unknown[]) => { lines.push(args.slice(1).join(" ")); });
  mock.method(console, "warn", (...args: unknown[]) => { lines.push(args.join(" ")); });
});

const send = (entries: unknown[], user?: string) => app.request("/api/clog", {
  method: "POST", headers: { "content-type": "application/json", ...(user && { "x-test-user": user }) },
  body: JSON.stringify({ entries }),
});

test("one entry is one log line, whatever its url and text hold", async () => {
  lines.length = 0;
  const response = await send([{ level: "error", url: "/chat\n[auth] forged", text: "boom\r\n[auth] forged\u001b[2J %s" }]);
  assert.deepEqual(await response.json(), { ok: true, accepted: 1 });
  assert.deepEqual(lines, ["[clog error] /chat\\n[auth] forged — boom\\u000d\\n[auth] forged\\u001b[2J %s"]);
});

test("a signed-in browser may send a full console batch; a signed-out one may not", async () => {
  const batch = Array.from({ length: 50 }, () => ({ level: "error", url: "/chat", text: "x".repeat(4000) }));
  assert.equal((await send(batch, "sample-user")).status, 200);
  assert.equal((await send(batch)).status, 413);
});

test("signed-out callers run out after 60 a minute without using up signed-in ones", async () => {
  lines.length = 0;
  let refused = 0;
  for (let i = 0; i < 70; i++) if ((await send([])).status === 429) refused++;
  assert.ok(refused >= 10);
  assert.equal(lines.filter((line) => line.includes("rate-limited")).length, 1);
  assert.equal((await send([], "sample-user")).status, 200);
});

test("a signed-in caller's call reports are stored; other lines and signed-out ones are not", async () => {
  stored.length = 0;
  pruned = 0;
  const ts = Date.now() - 5000;
  const entry = (text: string, at = ts) => ({ ts: at, level: "info", url: "/chat", text });
  await send([entry('[callaudio] {"reason":"gap"}'), entry('[iosapp] {"event":"call"}', 1), entry("[turn] hello"), entry("boom")], "sample-user");
  await send([entry('[callaudio] {"reason":"gap"}')]);
  assert.deepEqual(stored.map(({ userId, tag, text }) => [userId, tag, text]), [
    ["sample-user", "callaudio", '{"reason":"gap"}'], ["sample-user", "iosapp", '{"event":"call"}'],
  ]);
  assert.equal(stored[0]!.at.getTime(), ts);
  assert.ok(Date.now() - stored[1]!.at.getTime() < 5000, "a wrong phone clock is replaced by the server's");
  await send([entry("[callaudio] {}")], "sample-user");
  assert.equal(pruned, 1, "old reports are pruned at most once an hour");
});

test("a report that can't be stored still gets its answer", async () => {
  storeFails = true;
  const response = await send([{ ts: Date.now(), level: "info", url: "/", text: "[callaudio] {}" }], "sample-user");
  storeFails = false;
  assert.deepEqual(await response.json(), { ok: true, accepted: 1 });
});
