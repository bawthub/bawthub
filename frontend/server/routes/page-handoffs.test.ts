import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { createPageHandoffClient } from "../lib/auth/pageHandoffs";
import { setRequestUser } from "../lib/identity/requestUser";
import { createServiceAuth } from "../middleware/serviceAuth";
import { routeGuard } from "../middleware/routeGuard";
import { createPageHandoffRoutes } from "./page-handoffs";

const ID = "a".repeat(32);
const TOKEN = "t".repeat(40);
const events = [{ type: "text", text: "hunter2" }];

function fixture({ status = 200, body = '{"ok":true}' }: { status?: number; body?: string } = {}) {
  const sent: { url: string; bearer: string | null; body: unknown }[] = [];
  const app = new Hono<AppEnv>();
  app.use("/api/*", createServiceAuth({ sessions: false }));
  app.use("/api/*", async (c, next) => {
    // Stands in for userGuard.
    setRequestUser(c, { id: "casey", via: "proxy", email: null });
    await next();
  });
  app.use("/api/*", routeGuard);
  app.route("/", createPageHandoffRoutes(createPageHandoffClient({
    baseUrl: async () => "http://llm",
    token: () => TOKEN,
    fetch: async (url, init) => {
      sent.push({ url: String(url), bearer: new Headers(init?.headers).get("Authorization"), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(body, { status, headers: { "Content-Type": status === 200 && !init?.body ? "text/event-stream" : "application/json" } });
    },
  })));
  const post = (path: string, payload: unknown, headers: Record<string, string> = {}) => app.request(`/api/page-handoffs/${ID}/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload),
  });
  return { sent, post, live: (id = ID, headers = {}) => app.request(`/api/page-handoffs/${id}/live`, { headers }) };
}

test("the page streams to the signed-in person, asked for under their name", async () => {
  const { live, sent } = fixture({ body: 'data: {"type":"state","state":"waiting"}\n\n' });
  const res = await live();
  assert.equal(res.headers.get("Content-Type"), "text/event-stream");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.match(await res.text(), /waiting/);
  assert.deepEqual(sent, [{ url: `http://llm/v1/admin/page-handoffs/${ID}/live?actor=casey`, bearer: `Bearer ${TOKEN}`, body: null }]);
});

test("their input and their answer are passed on under their name", async () => {
  const { post, sent } = fixture();
  assert.deepEqual(await (await post("input", { events })).json(), { ok: true });
  assert.equal((await post("end", { state: "done" })).status, 200);
  assert.deepEqual(sent.map(({ url, body }) => [url.split("/").pop(), body]),
    [["input", { actor: "casey", events }], ["end", { actor: "casey", state: "done" }]]);
});

test("a bot reaches none of it", async () => {
  const headers = { "x-agent-bot-id": "some-bot" };
  const { post, live, sent } = fixture();
  assert.deepEqual([(await live(ID, headers)).status, (await post("input", { events }, headers)).status,
    (await post("end", { state: "done" }, headers)).status], [403, 403, 403]);
  assert.equal(sent.length, 0);
});

test("someone else's page, one that is over and a bad request say so", async () => {
  for (const [status, expected] of [[404, 404], [410, 410], [422, 400], [500, 503], [401, 503]]) {
    const { post, live } = fixture({ status, body: "{}" });
    assert.equal((await post("input", { events })).status, expected);
    assert.equal((await live()).status, expected);
  }
  const { post, live, sent } = fixture();
  assert.equal((await live("not-an-id")).status, 404);
  for (const [path, body] of [["input", { events, actor: "robin" }], ["input", {}], ["end", { state: "cleared" }], ["end", { state: "done", actor: "robin" }]] as const) {
    assert.equal((await post(path, body)).status, 400);
  }
  assert.equal(sent.length, 0);
});

test("a failure is logged without what was typed", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  assert.equal((await fixture({ status: 500, body: "{}" }).post("input", { events })).status, 503);
  assert.equal(logged.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(logged.mock.calls[0].arguments), /hunter2/);
});
