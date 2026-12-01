import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { chatRoutes } from "./chat";

test("chat proxy preserves avatar classifier fields and does not invent them for ordinary chat", async (t) => {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "fixture", email: null, via: "picker" });
    await next();
  });
  app.route("/", chatRoutes);
  const upstream: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/health") return Response.json({ status: "ok" });
    upstream.push(JSON.parse(String(init?.body)));
    return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  });
  const animations = [{ name: "nod", description: "Agreement" }];
  for (const fields of [
    { avatar_visible: true, animations },
    { avatar_visible: false },
    {},
  ]) {
    const response = await app.request("/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botId: "avatar-proxy-fixture", messages: [{ role: "user", content: "Yes!" }], tts_mode: true, ...fields }),
    });
    assert.equal(response.status, 200);
    await response.text();
  }
  assert.equal(upstream.length, 3);
  assert.equal(upstream[0].avatar_visible, true);
  assert.equal(upstream[0].tts_mode, true);
  assert.deepEqual(upstream[0].animations, animations);
  assert.equal(upstream[1].avatar_visible, false);
  assert.ok(!("animations" in upstream[1]));
  assert.ok(!("avatar_visible" in upstream[2]));
  assert.ok(!("animations" in upstream[2]));
});
