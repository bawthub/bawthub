import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { withoutPrivateBots } from "../lib/hiddenBots";
import { setRequestUser, setSignInStatus, type UserVia } from "../lib/identity/requestUser";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import { hiddenBots } from "./hiddenBots";

const BOTS = [{ slug: "alpha", tags: ["coder"] }, { slug: "secret", tags: ["private"] }, { slug: "legacy", tags: [], include_in_global_search: false }];
const realFetch = globalThis.fetch;
let reads = 0;
let up = true;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (!String(input).endsWith("/v1/bots")) return Response.json({ ok: true });
    reads += 1;
    return up ? Response.json({ data: BOTS }) : new Response("{}", { status: 500 });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });

type Caller = "member" | "admin" | "bot" | "picker";
const REPLIES: Record<string, unknown> = {
  "/api/tasks/tasks": { tasks: [{ id: "t1", agentBotId: "secret" }, { id: "t2", agentBotId: "alpha" }] },
  "/api/tasks/counts": { alpha: { QUEUED: 1 }, secret: { QUEUED: 2 } },
  "/api/tasks/tasks/t1": { id: "t1", botId: "Secret" },
  "/api/bot-colors": { colors: ["red"] },
  "/api/preferences": { value: { bot: "secret" } },
  "/api/tasks/retros/weekly": { byBot: [{ key: "secret" }], spend: [{ bot: "secret", cost: 1 }, { bot: "alpha", cost: 2 }] },
};

function send(caller: Caller, path: string, init?: RequestInit) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (caller === "bot") setServiceCaller(c, { kind: "bot", botId: "alpha", verified: true });
    const via: UserVia = caller === "picker" ? "picker" : "session";
    // A picked profile means sign-in is off, which is the status left unset.
    if (caller !== "picker") setSignInStatus(c, "user");
    setRequestUser(c, { id: "sample", email: null, via, role: caller === "admin" ? "admin" : "user" });
    await next();
  });
  app.use("/api/*", hiddenBots());
  app.post("/api/tasks/tasks", async (c) => c.json({ got: await c.req.json() }));
  app.get("/api/files", () => new Response('{"bot":"secret"}', { headers: { "content-type": "application/json", "content-disposition": "attachment" } }));
  app.get("*", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(REPLIES[c.req.path] as object);
  });
  return app.request(`http://localhost${path}`, init);
}
const post = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("a request naming a private bot is answered like one naming a made-up bot", async () => {
  for (const name of ["secret", "SECRET", "legacy", "made-up"]) {
    for (const reply of [await send("member", `/api/tasks/tasks?agentBotId=${name}`), await send("member", "/api/tasks/tasks", post({ title: "x", agentBotId: name })),
      await send("member", "/api/tasks/tasks", post({ bot_ids: ["alpha", name] }))]) {
      assert.equal(reply.status, 404);
      assert.deepEqual(await reply.json(), { error: `Bot '${name}' not found` });
    }
  }
});

test("a visible bot, no bot and the filters that mean every bot go through, body intact", async () => {
  assert.deepEqual(await (await send("member", "/api/tasks/tasks", post({ title: "x", agentBotId: "alpha" }))).json(), { got: { title: "x", agentBotId: "alpha" } });
  for (const query of ["", "?agentBotId=", "?bot=all", "?bot=unassigned", "?agentBotId=alpha"]) {
    assert.equal((await send("member", `/api/tasks/tasks${query}`)).status, 200, query);
  }
  assert.deepEqual(await (await send("member", "/api/tasks/tasks", post({ agentBotId: null }))).json(), { got: { agentBotId: null } });
});

test("replies leave private bots out, and a private bot's own record isn't found", async () => {
  const list = await send("member", "/api/tasks/tasks");
  assert.equal(list.headers.get("cache-control"), "no-store");
  assert.deepEqual(await list.json(), { tasks: [{ id: "t1", agentBotId: null }, { id: "t2", agentBotId: "alpha" }] });
  assert.deepEqual(await (await send("member", "/api/tasks/counts")).json(), { alpha: { QUEUED: 1 } });
  const own = await send("member", "/api/tasks/tasks/t1");
  assert.equal(own.status, 404);
  assert.equal((await own.text()).includes("ecret"), false);
});

test("admins, bots and picked profiles get everything", async () => {
  for (const caller of ["admin", "bot", "picker"] as const) {
    for (const path of Object.keys(REPLIES)) assert.deepEqual(await (await send(caller, path)).json(), REPLIES[path], `${caller} ${path}`);
    assert.equal((await send(caller, "/api/tasks/tasks?agentBotId=secret")).status, 200);
  }
});

test("usage counts and names every bot for everyone, and can be narrowed to a private one", async () => {
  const path = "/api/tasks/retros/weekly";
  for (const query of ["", "?bots=secret"]) assert.deepEqual(await (await send("member", path + query)).json(), REPLIES[path], query);
});

test("a person's own words, files and llm-bawt's replies are left as they are", async () => {
  assert.deepEqual(await (await send("member", "/api/preferences")).json(), REPLIES["/api/preferences"]);
  assert.equal(await (await send("member", "/api/files")).text(), '{"bot":"secret"}');
  assert.equal((await send("member", "/api/llm/bots?bot_id=secret")).status, 200);
});

test("the bots are read only when a reply names one, and nothing is shown while they can't be", async () => {
  reads = 0;
  assert.equal((await send("member", "/api/bot-colors")).status, 200);
  assert.equal(reads, 0);
  up = false;
  try {
    for (const path of ["/api/tasks/tasks", "/api/tasks/tasks?agentBotId=alpha"]) {
      const reply = await send("member", path);
      assert.equal(reply.status, 503);
      assert.equal((await reply.text()).includes("secret"), false);
    }
    assert.equal((await send("member", "/api/bot-colors")).status, 200);
  } finally { up = true; }
});

test("every shape that names a bot", () => {
  const shown = (value: unknown) => withoutPrivateBots(value, (name) => name.replace(/^bot:/, "") === "secret");
  const same = (value: unknown) => assert.deepEqual(shown(value), value);
  for (const record of [{ bot: "secret" }, { bot_id: "secret" }, { ownerBotId: "secret" }, { actorType: "bot", actorId: "secret" }]) {
    assert.equal(shown(record), undefined);
    assert.deepEqual(shown({ rows: [record, { id: 1 }] }), { rows: [{ id: 1 }] });
  }
  for (const key of ["agentBotId", "requesterBotId", "wakeBotId", "linkedBotSlug", "resolvedByActorId", "author_entity_id", "createdBy", "target"]) {
    assert.deepEqual(shown({ id: 1, [key]: "secret" }), { id: 1, [key]: null }, key);
  }
  assert.deepEqual(shown({ bots: { alpha: {}, secret: {} }, executing: ["alpha", "secret"], unreadByBot: { secret: { info: 1 } }, coordinators: ["bot:secret"] }),
    { bots: { alpha: {} }, executing: ["alpha"], unreadByBot: {}, coordinators: [] });
  assert.deepEqual(shown({ lanes: [{ id: "secret", rows: [] }, { id: "review", rows: [] }] }), { lanes: [{ id: "review", rows: [] }] });
  assert.deepEqual(shown({ changes: [{ field: "agentBotId", from: "secret", to: "alpha" }] }), { changes: [{ field: "agentBotId", from: null, to: "alpha" }] });
  // A person or a title may share a bot's name, and what somebody said stays as said.
  same({ actorType: "user", actorId: "secret" });
  same({ title: "secret", id: "secret", content: { bot: "secret" }, changes: [{ field: "title", from: "secret", to: "x" }] });
});
