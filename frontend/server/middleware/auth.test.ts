// A failed profile lookup is not "nobody": the last known profile is reused,
// and with none known the request gets 503, never anonymous or admin access.
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { requestUser, requestUserIsAdmin } from "../lib/identity/requestUser";
import { createUserGuard } from "../lib/identity/userGuard";
import type { UserDirectory } from "../lib/identity/userDirectory";
import { authMiddleware } from "./auth";

const directory = { has: async () => true, size: async () => 1, list: async () => ["alice"], invalidate() {} } as UserDirectory;

function app() {
  const a = new Hono<AppEnv>();
  a.use("*", authMiddleware);
  a.use("/api/*", createUserGuard(directory, { NODE_ENV: "production" }));
  a.get("/api/*", (c) => c.json({ user: requestUser(c), admin: requestUserIsAdmin(c) }));
  return a;
}

test("a failed profile lookup reuses the last answer, else 503", async (t) => {
  let lookup: () => Response | Promise<Response> = () => Response.json({ found: true, entity_id: "alice" });
  let signal: AbortSignal | null | undefined;
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    if (new URL(String(input)).pathname !== "/v1/profiles/lookup") return Response.json({ ok: true });
    signal = init?.signal;
    return lookup();
  });
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const previous = { ...process.env };
  Object.assign(process.env, { BAWTHUB_IDENTITY_HEADERS: "trusted", BAWTHUB_IDENTITY_PROXY_SECRET: "p".repeat(40) });
  const get = (email: string, path = "/api/chat/sessions") => app().request(path, { headers: { "x-forwarded-email": email, "x-bawthub-proxy-secret": "p".repeat(40) } });
  try {
    assert.deepEqual(await (await get("alice@example.test")).json(), { user: "alice", admin: true });
    assert.ok(signal, "the lookup has a time limit");

    for (const failure of [() => new Response("no", { status: 500 }), () => Promise.reject(new Error("down"))]) {
      lookup = failure;
      t.mock.timers.tick(10 * 60_000);
      assert.deepEqual(await (await get("alice@example.test")).json(), { user: "alice", admin: true });
      const unknown = await get("someone@example.test");
      assert.equal(unknown.status, 503);
      assert.equal(((await unknown.json()) as { code: string }).code, "user_directory_unavailable");
      assert.deepEqual(await (await get("someone@example.test", "/api/health")).json(), { user: null, admin: false });
    }

    // A real "no such user" is remembered as that, and gets no further.
    lookup = () => Response.json({ found: false });
    assert.equal((await get("alice@example.test")).status, 401);
  } finally {
    process.env = previous;
  }
});
