// TASK-1467 §7: with sessions on, only the service token makes a request a
// bot/cron caller; a forged header earns nothing and a wrong token is 401.
// With sessions off, headers without the token are believed but unverified.
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { resolveActor } from "../lib/agentActivity";
import { requestUser, setRequestUser } from "../lib/identity/requestUser";
import { botTurnUser, verifiedServiceCaller } from "../lib/identity/serviceCaller";
import { createServiceAuth } from "./serviceAuth";

const TOKEN = "k".repeat(40);
const env = { BAWTHUB_SERVICE_TOKEN: TOKEN };

function app(opts: { sessions: boolean; requireToken?: boolean; signedIn?: string; tokenEnv?: NodeJS.ProcessEnv }) {
  const a = new Hono<AppEnv>();
  a.use("*", createServiceAuth({ sessions: opts.sessions, requireToken: opts.requireToken, env: opts.tokenEnv ?? env }));
  a.use("*", async (c, next) => {
    if (opts.signedIn) setRequestUser(c, { id: opts.signedIn, email: null, via: "session" });
    await next();
  });
  a.get("/who", (c) => c.json({ actor: resolveActor(c), verified: !!verifiedServiceCaller(c) }));
  return a;
}

async function who(a: Hono<AppEnv>, headers: Record<string, string>) {
  const res = await a.request("/who", { headers });
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
}

test("sessions on: a forged bot header without the token is not the bot", async () => {
  assert.deepEqual(await who(app({ sessions: true }), { "x-agent-bot-id": "forged" }), {
    status: 200, body: { actor: { actorType: "user", actorId: null }, verified: false },
  });
  // A signed-in user who also sends the header is attributed as the user.
  assert.deepEqual((await who(app({ sessions: true, signedIn: "alice" }), { "x-agent-bot-id": "forged" })).body, {
    actor: { actorType: "user", actorId: "alice" }, verified: false,
  });
});

test("sessions on: the valid token plus a bot id is that bot; a cron header is that job", async () => {
  const auth = { authorization: `Bearer ${TOKEN}` };
  assert.deepEqual((await who(app({ sessions: true }), { ...auth, "x-agent-bot-id": "byte" })).body, {
    actor: { actorType: "bot", actorId: "byte" }, verified: true,
  });
  assert.deepEqual((await who(app({ sessions: true }), { ...auth, "x-agent-cron": "project-manager" })).body, {
    actor: { actorType: "cron", actorId: "project-manager" }, verified: true,
  });
  assert.deepEqual((await who(app({ sessions: true }), auth)).body, {
    actor: { actorType: "system", actorId: "service" }, verified: true,
  });
  assert.equal((await who(app({ sessions: true }), { ...auth, "x-agent-bot-id": "bad id!" })).status, 400);
});

test("the person whose turn a bot writes from is believed only beside the token, and never becomes the request's user", async () => {
  for (const sessions of [true, false]) {
    const a = new Hono<AppEnv>();
    a.use("*", createServiceAuth({ sessions, env }));
    a.get("/for", (c) => c.json({ forUser: botTurnUser(c), user: requestUser(c) }));
    const read = async (headers: Record<string, string>) =>
      (await a.request("/for", { headers: { "x-agent-bot-id": "byte", "x-agent-for-user": "sam", ...headers } })).json();
    assert.deepEqual(await read({ authorization: `Bearer ${TOKEN}` }), { forUser: "sam", user: null });
    assert.deepEqual(await read({}), { forUser: null, user: null });
  }
});

test("sessions on: a wrong token is 401, with or without a bot header", async () => {
  for (const headers of [{ authorization: "Bearer wrong" }, { authorization: `Bearer ${TOKEN}x`, "x-agent-bot-id": "byte" }]) {
    const res = await app({ sessions: true }).request("/who", { headers });
    assert.equal(res.status, 401);
    assert.equal(((await res.json()) as { code: string }).code, "service_token_invalid");
  }
});

test("the internal port with sessions on requires the token", async () => {
  assert.equal((await who(app({ sessions: true, requireToken: true }), { "x-agent-bot-id": "byte" })).status, 401);
  assert.equal((await who(app({ sessions: true, requireToken: true }), { authorization: `Bearer ${TOKEN}` })).status, 200);
});

test("sessions off: headers are believed as today, and any bearer is ignored rather than rejected", async () => {
  assert.deepEqual((await who(app({ sessions: false }), { "x-agent-bot-id": "fake-bot" })).body, {
    actor: { actorType: "bot", actorId: "fake-bot" }, verified: false,
  });
  // llm-bawt may send the token before this deployment configures one.
  assert.deepEqual((await who(app({ sessions: false, tokenEnv: {} }), { authorization: `Bearer ${TOKEN}`, "x-agent-cron": "pm" })).body, {
    actor: { actorType: "cron", actorId: "pm" }, verified: false,
  });
  assert.deepEqual((await who(app({ sessions: false }), { authorization: `Bearer ${TOKEN}`, "x-agent-bot-id": "byte" })).body, {
    actor: { actorType: "bot", actorId: "byte" }, verified: true,
  });
});

test("sessions off: the valid token alone is the service; a malformed caller name is refused", async () => {
  const auth = { authorization: `Bearer ${TOKEN}` };
  assert.deepEqual((await who(app({ sessions: false }), auth)).body, {
    actor: { actorType: "system", actorId: "service" }, verified: true,
  });
  assert.equal((await who(app({ sessions: false }), { ...auth, "x-agent-bot-id": "bad id!" })).status, 400);
  assert.deepEqual((await who(app({ sessions: false, signedIn: "picked-user" }), {})).body, {
    actor: { actorType: "user", actorId: "picked-user" }, verified: false,
  });
});

test("sessions on: a personal token passes to the session lookup, never as a service caller; refused on the internal port", async () => {
  const headers = { authorization: "Bearer bhpat_sampletokenvalue", "x-agent-bot-id": "byte" };
  assert.deepEqual(await who(app({ sessions: true }), headers), {
    status: 200, body: { actor: { actorType: "user", actorId: null }, verified: false },
  });
  assert.equal((await who(app({ sessions: true, requireToken: true }), headers)).status, 401);
});
