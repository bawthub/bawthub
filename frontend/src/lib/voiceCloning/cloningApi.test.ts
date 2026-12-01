import assert from "node:assert/strict";
import test from "node:test";
import { downloadPercent, normalizeToken, saveCloningToken } from "./cloningApi";

const TOKEN = "hf_abcdefghijklmnopqrstuvwxyz0123456789";

function fake(status: number, body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as typeof fetch;
}

test("each server result maps to its own outcome", async () => {
  assert.equal(await saveCloningToken(TOKEN, fake(200, { result: "ok" })), "ok");
  assert.equal(await saveCloningToken(TOKEN, fake(422, { result: "invalid_token" })), "invalid_token");
  assert.equal(await saveCloningToken(TOKEN, fake(422, { result: "terms_not_accepted" })), "terms_not_accepted");
  assert.equal(await saveCloningToken(TOKEN, fake(502, { result: "network" })), "network");
  assert.equal(await saveCloningToken(TOKEN, fake(503, { result: "pocket_unavailable" })), "pocket_unavailable");
  assert.equal(await saveCloningToken(TOKEN, fake(500, {})), "error");
  assert.equal(await saveCloningToken(TOKEN, (async () => { throw new TypeError("offline"); }) as typeof fetch), "network");
});

test("the token is sent only in the POST body", async () => {
  let seen: { url: string; init?: RequestInit } | null = null;
  await saveCloningToken(TOKEN, (async (url: string, init?: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify({ result: "ok" }), { status: 200 });
  }) as unknown as typeof fetch);
  assert.ok(seen);
  const { url, init } = seen as { url: string; init: RequestInit };
  assert.equal(url, "/api/v1/tts/admin/pocket/cloning/token");
  assert.equal(init.method, "POST");
  assert.doesNotMatch(url, /hf_/);
  assert.deepEqual(JSON.parse(String(init.body)), { token: TOKEN });
});

test("pasted tokens are trimmed and shape-checked", () => {
  assert.equal(normalizeToken(`  ${TOKEN}\n`), TOKEN);
  assert.equal(normalizeToken("not-a-token"), null);
  assert.equal(normalizeToken("hf_short"), null);
});

test("download percent needs a known total", () => {
  assert.equal(downloadPercent({ state: "downloading", bytes: 50, total: 200, error: null }), 25);
  assert.equal(downloadPercent({ state: "downloading", bytes: 50, total: null, error: null }), null);
  assert.equal(downloadPercent({ state: "ready", bytes: 300, total: 200, error: null }), 100);
});
