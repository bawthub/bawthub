import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { createUserDirectory } from "../lib/identity/userDirectory";
import { createUserGuard, withEnrollStatus, type SessionSource } from "../lib/identity/userGuard";
import { live2dCoreRoutes } from "./live2d-core";

const url = "/api/avatar/live2d-core.js";
const script = "/* test fixture, not the Cubism Core */";
const picker = { headers: { cookie: "bawthub-subject=viewer" } };
const sessionUser: SessionSource = {
  sessionUser: async () => ({ status: "user", user: { entityId: "viewer", email: null, role: "user" } }),
};

type ReadCore = NonNullable<Parameters<typeof live2dCoreRoutes>[0]>;

function fixture(readCore: ReadCore, sessions: SessionSource | null = null) {
  const directory = createUserDirectory(async () => new Set(["viewer"]));
  const guard = createUserGuard(
    directory, { BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY: "selected-subject" }, sessions, () => ["127.0.0.1"],
  );
  const app = new Hono();
  app.use("/api/*", sessions ? guard : withEnrollStatus(guard));
  app.route("/", live2dCoreRoutes(readCore));
  return app;
}

test("admitted viewers can read Core with the DEV picker or a non-admin session", async () => {
  let reads = 0;
  const readCore = async () => { reads++; return Buffer.from(script); };
  const request = `${url}?path=ignored.js`;
  const responses = [await fixture(readCore).request(request, picker),
    await fixture(readCore, sessionUser).request(request)];
  for (const res of responses) {
    assert.equal(res.status, 200);
    assert.match(res.headers.get("Content-Type") ?? "", /^text\/javascript/);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(await res.text(), script);
  }
  assert.equal((await fixture(readCore).request(`${url}/other.js`, picker)).status, 404);
  assert.equal(reads, 2);
});

test("unadmitted requests are rejected by the shared API guard before any file read", async () => {
  const readCore = async () => assert.fail("tried to read the private file");
  const dev = fixture(readCore);
  assert.equal((await dev.request(url)).status, 401);
  assert.equal((await dev.request(url, { headers: { "x-forwarded-user": "viewer" } })).status, 401);
  assert.equal((await fixture(readCore, { sessionUser: async () => ({ status: "none" }) }).request(url, picker)).status, 401);
  assert.equal((await fixture(readCore, { sessionUser: async () => ({ status: "unavailable" }) }).request(url)).status, 503);
});

test("missing Core falls back for an admitted viewer", async () => {
  for (const code of ["ENOENT", "ENOTDIR"]) {
    const app = fixture(async () => { throw Object.assign(new Error("fixture missing"), { code }); });
    const res = await app.request(url, picker);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(await res.text(), "Live2D is not installed");
  }
});
