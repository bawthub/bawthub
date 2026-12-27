import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { ORIGIN_ERRORS, proxyIntegration } from "../../../server/middleware/integrationProxy";
import { integrationError, integrationsApi } from "./api";
import { nextcloudApi } from "./nextcloudApi";

// TASK-1563 review S1: each client turns the proxy's origin refusal into its
// explanation, not "BawtHub didn't get an answer".
const tenant = "http://192.0.2.10:3100";
const proxy = new Hono();
proxy.all("*", (c) => proxyIntegration(c, new URL(`http://app:8642${new URL(c.req.url).pathname}`)));

for (const [label, invoke] of [
  ["integrations", () => integrationsApi.connect("google-keep", "/setup")],
  ["nextcloud", () => nextcloudApi.login("https://cloud.example.test")],
] as const) {
  test(`the ${label} client explains that connecting needs HTTPS`, async (t) => {
    t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => proxy.request(
      tenant + String(url).replace("/api/chat/proxy", ""),
      { ...init, headers: { ...(init?.headers as Record<string, string>), host: "192.0.2.10:3100", origin: tenant } },
    ));
    await assert.rejects(invoke(), { message: ORIGIN_ERRORS.https_required });
  });
}

test("integration copy matches every proxy origin code", () => {
  for (const [code, message] of Object.entries(ORIGIN_ERRORS)) assert.equal(integrationError(code), message);
});
