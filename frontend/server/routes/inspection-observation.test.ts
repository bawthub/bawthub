import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import type { AuthDeployment } from "../lib/auth/deployment";
import { INSPECTION_MAC_HEADER, INSPECTION_MAX_BODY } from "../lib/auth/inspectionAttestation";
import { createServiceAuth } from "../middleware/serviceAuth";
import { createInspectionObservationRoutes, INSPECTION_TASKS_PATH } from "./inspection-observation";

const baseURL = "https://tenant.example";
const key = Buffer.alloc(32, 42); // Test fixture only.
const serviceToken = "fake-service-token-only-for-test-fixture";
const bearer = { Authorization: `Bearer ${serviceToken}` };
const optedIn = { sessions: true, baseURL } as const;

function fixture(deployment: AuthDeployment = optedIn, context = true, configuredKey: Buffer | null = key) {
  let reads = 0;
  const app = new Hono();
  if (context) app.use("*", createServiceAuth({ sessions: deployment.sessions && !deployment.enroll, requireToken: true, env: { BAWTHUB_SERVICE_TOKEN: serviceToken } }));
  app.route("/", createInspectionObservationRoutes({
    deployment, key: () => configuredKey,
    isInstalledBot: async (botId) => botId === "worker-1",
    observe: async (caller, viewport) => {
      reads++;
      if (caller.accountId !== "account-1" || caller.userId !== "owner-1") return { status: "revoked" };
      assert.equal(viewport, "phone");
      assert.equal(caller.origin, baseURL);
      return { status: "connected", screenshot: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) };
    },
  }));
  return { app, reads: () => reads };
}

function signed({ accountId = "account-1", botId = "worker-1", origin = baseURL } = {}) {
  const iat = Date.now();
  const body = JSON.stringify({ op: "observe_tasks", aud: "bawthub-internal", iat,
    exp: iat + 15_000, nonce: randomBytes(16).toString("hex"), origin,
    accountId, botId, userId: "owner-1", viewport: "phone" });
  const signature = createHmac("sha256", key).update("bawthub:inspection:tasks:v1\0").update(body).digest("hex");
  return { body, method: "POST", headers: { "Content-Type": "application/json", [INSPECTION_MAC_HEADER]: signature } };
}

void test("observation requires verified service auth and independently valid app attestation", async () => {
  const { app, reads } = fixture();
  const request = signed();
  assert.equal((await app.request(INSPECTION_TASKS_PATH, request)).status, 401);
  assert.equal((await app.request(INSPECTION_TASKS_PATH, { ...request, headers: { ...bearer, "Content-Type": "application/json" } })).status, 401);
  assert.equal((await fixture(optedIn, false).app.request(INSPECTION_TASKS_PATH, { ...request, headers: { ...request.headers, ...bearer } })).status, 401);
  assert.equal((await fixture(optedIn, true, null).app.request(INSPECTION_TASKS_PATH, { ...request, headers: { ...request.headers, ...bearer } })).status, 401);
  assert.equal(reads(), 0);
  const authenticated = { ...request, headers: { ...request.headers, ...bearer } };
  const success = await app.request(INSPECTION_TASKS_PATH, authenticated);
  assert.equal(success.status, 200);
  assert.equal(success.headers.get("Content-Type"), "image/png");
  assert.equal(success.headers.get("Cache-Control"), "no-store");
  assert.deepEqual([...new Uint8Array(await success.arrayBuffer())], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal((await app.request(INSPECTION_TASKS_PATH, authenticated)).status, 401);
  assert.equal(reads(), 1);
});

void test("no route in off or enroll; non-fixed requests cannot reach the read", async () => {
  const send = (app: Hono, options = signed(), path = INSPECTION_TASKS_PATH) =>
    app.request(path, { ...options, headers: { ...options.headers, ...bearer } });
  assert.equal((await send(fixture({ sessions: false }).app)).status, 404);
  assert.equal((await send(fixture({ ...optedIn, enroll: true }).app)).status, 404);
  const { app, reads } = fixture();
  assert.equal((await app.request(INSPECTION_TASKS_PATH, { headers: bearer })).status, 404);
  assert.equal((await send(app, signed(), `${INSPECTION_TASKS_PATH}?botId=other`)).status, 400);
  assert.equal((await send(app, { ...signed(), body: "x".repeat(INSPECTION_MAX_BODY + 1) })).status, 400);
  assert.equal((await send(app, signed({ origin: "https://other.example" }))).status, 401);
  assert.equal((await send(app, signed({ botId: "removed" }))).status, 403);
  assert.equal(reads(), 0);
  const denied = await send(app, signed({ accountId: "other-account" }));
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { status: "revoked" });
});
