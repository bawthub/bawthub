import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { chatRoutes } from "./chat";

// userGuard (TASK-1337) has already resolved the request user.
const app = new Hono<AppEnv>();
app.use("*", async (c, next) => { setRequestUser(c, { id: "operator", email: null, via: "picker" }); await next(); });
app.route("/", chatRoutes);

const BASE = { turnId: "t1", message: "continue", messageId: "m1", botId: "al", userId: "operator" };

async function steer(body: Record<string, unknown>) {
  const forwarded: Record<string, unknown>[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    forwarded.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, detail: "steered", turn_id: "t1", message_id: "m1", session_id: "session-a" });
  });
  try {
    const response = await app.request("/api/chat/steer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { response, forwarded };
  } finally {
    fetchMock.mock.restore();
  }
}

test("steer preserves selected durable session and authoritative acknowledgement", async () => {
  const { response, forwarded } = await steer({ ...BASE, sessionId: " session-a " });
  assert.equal(response.status, 200);
  assert.deepEqual(forwarded, [{
    turn_id: "t1", message: "continue", message_id: "m1", bot_id: "al", user_id: "operator", session_id: "session-a",
  }]);
  assert.equal(((await response.json()) as { session_id?: string }).session_id, "session-a");
  for (const sessionId of ["", "  ", 7, {}, []]) {
    const invalid = await steer({ ...BASE, sessionId });
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.forwarded.length, 0);
  }
  for (const sessionId of [undefined, null]) {
    const unscoped = await steer({ ...BASE, sessionId });
    assert.equal(unscoped.response.status, 200);
    assert.equal("session_id" in unscoped.forwarded[0], false);
  }
});

test("steer forwards an explicit priority (TASK-1160)", async () => {
  for (const priority of ["now", "next"]) {
    const { response, forwarded } = await steer({ ...BASE, priority });
    assert.equal(response.status, 200);
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].priority, priority);
  }
});

test("steer omits priority when absent so the upstream default applies", async () => {
  const { response, forwarded } = await steer(BASE);
  assert.equal(response.status, 200);
  assert.equal("priority" in forwarded[0], false);
  assert.equal("allow_queue" in forwarded[0], false);
});

test("exact recovery forbids queue fallback end-to-end", async () => {
  const { response, forwarded } = await steer({ ...BASE, priority: "now", allowQueue: false });
  assert.equal(response.status, 200);
  assert.equal(forwarded[0].allow_queue, false);
  const invalid = await steer({ ...BASE, allowQueue: "false" });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.forwarded.length, 0);
});

test("steer rejects an unknown priority without calling upstream", async () => {
  const { response, forwarded } = await steer({ ...BASE, priority: "urgent" });
  assert.equal(response.status, 400);
  assert.equal(forwarded.length, 0);
});

test("steer acts as the request user: a foreign userId is refused, an omitted one is filled (TASK-1337)", async () => {
  const foreign = await steer({ ...BASE, userId: "mallory" });
  assert.equal(foreign.response.status, 403);
  assert.equal(foreign.forwarded.length, 0);
  const withoutUser: Partial<typeof BASE> = { ...BASE };
  delete withoutUser.userId;
  const filled = await steer(withoutUser);
  assert.equal(filled.response.status, 200);
  assert.equal(filled.forwarded[0].user_id, "operator");
});

test("TASK-774: steer forwards uploaded image IDs and validates them", async () => {
  const { response, forwarded } = await steer({ ...BASE, attachmentIds: [" ma_1 ", "ma_2"] });
  assert.equal(response.status, 200);
  assert.deepEqual(forwarded[0].attachment_ids, ["ma_1", "ma_2"]);
  const plain = await steer(BASE);
  assert.equal("attachment_ids" in plain.forwarded[0], false);
  for (const attachmentIds of ["ma_1", [""], [7], Array(9).fill("ma")]) {
    const invalid = await steer({ ...BASE, attachmentIds });
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.forwarded.length, 0);
  }
});

test("TASK-4901: the waiting message to join goes along, on both ways to send", async () => {
  assert.equal((await steer({ ...BASE, join: "m0" })).forwarded[0].join, "m0");
  for (const join of [undefined, "", 7]) assert.equal("join" in (await steer({ ...BASE, join })).forwarded[0], false);
  const forwarded: Record<string, unknown>[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (_input: string | URL | Request, init?: RequestInit) => {
    if (init?.body) forwarded.push(JSON.parse(String(init.body)));
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  try {
    for (const join of ["m0", undefined]) {
      await app.request("/api/chat", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], botId: "al", user: "operator", join }) });
    }
  } finally { fetchMock.mock.restore(); }
  assert.deepEqual(forwarded.map((body) => body.join), ["m0", undefined]);
});
