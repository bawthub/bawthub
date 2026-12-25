import assert from "node:assert/strict";
import test from "node:test";
import { fetchProductionUrl, PRODUCTION_URL_KEY, productionUrlFromSettings, publicSurfaceUrl } from "./publicSurfaceUrls";

test("only absolute HTTP(S) public destinations without credentials are links", () => {
  assert.equal(publicSurfaceUrl("https://prod.example.test"), "https://prod.example.test/");
  assert.equal(publicSurfaceUrl("http://localhost:3000/chat"), "http://localhost:3000/chat");
  for (const bad of [null, undefined, {}, "", " ", "/chat", "//example.test", "javascript:alert(1)", "data:text/html,x", "https://user:pass@example.test"]) {
    assert.equal(publicSurfaceUrl(bad), null);
  }
});

test("production URL resolves only from the exact global setting, not bot overrides", () => {
  const row = { scope_type: "global", scope_id: "*", key: PRODUCTION_URL_KEY, value: "https://prod.example.test" };
  assert.equal(productionUrlFromSettings({ settings: [
    { ...row, scope_type: "bot", scope_id: "fixture", value: "https://bot.example.test" },
    { ...row, key: "other", value: "https://other.example.test" },
    row,
  ] }), "https://prod.example.test/");
  for (const payload of [null, {}, { settings: {} }, { settings: [] }, { settings: [{ ...row, value: "javascript:alert(1)" }] }]) {
    assert.equal(productionUrlFromSettings(payload), null);
  }
});

test("the configuration read requests exactly one public setting and propagates failures", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    requests.push(input);
    return new Response(JSON.stringify({ settings: [
      { scope_type: "global", scope_id: "*", key: PRODUCTION_URL_KEY, value: "https://prod.example.test/" },
    ] }));
  });
  assert.equal(await fetchProductionUrl(), "https://prod.example.test/");
  const url = new URL(requests[0], "https://app.example.test");
  assert.equal(url.pathname, "/api/chat/proxy/v1/settings/all");
  assert.equal(url.searchParams.get("scope_type"), "global");
  assert.equal(url.searchParams.get("scope_id"), "*");
  assert.equal(url.searchParams.get("key"), PRODUCTION_URL_KEY);
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  await assert.rejects(fetchProductionUrl(), /503/);
});
