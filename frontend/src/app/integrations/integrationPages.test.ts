import assert from "node:assert/strict";
import test from "node:test";

import {
  clearPendingConnect, integrationDetailPath, integrationDetailTarget, isIntegrationView, OAUTH_RETURN_PATH,
  pendingConnect, rememberPendingConnect,
} from "./integrationPages";
import { legacyRedirectTarget } from "@/lib/navigation/catalog";

function memoryStore() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
}

test("each integration has its own page under Settings › Integrations", () => {
  assert.equal(integrationDetailPath("google-keep"), "/settings/integrations/google-keep");
  assert.equal(integrationDetailPath("a b"), "/settings/integrations/a%20b");
});

test("OAuth returns to a path the server accepts, and its alias keeps the callback result", () => {
  // llm-bawt RETURN_PATHS: {"/tools/settings/integrations", "/setup"}.
  assert.equal(OAUTH_RETURN_PATH, "/tools/settings/integrations");
  assert.equal(legacyRedirectTarget(OAUTH_RETURN_PATH, "?integration_result=connected"),
    "/settings/integrations?integration_result=connected");
  assert.equal(legacyRedirectTarget(OAUTH_RETURN_PATH, "?integration_error=access_denied"),
    "/settings/integrations?integration_error=access_denied");
});

test("the server's real callbacks (no integration id) reopen the integration this tab started", () => {
  const store = memoryStore();
  assert.equal(pendingConnect(store), null);
  rememberPendingConnect("google-keep", store, 1_000);
  const pending = pendingConnect(store, 1_000 + 60_000);
  assert.equal(pending, "google-keep");
  assert.equal(integrationDetailTarget("?integration_result=connected", "", pending),
    "/settings/integrations/google-keep?integration_result=connected");
  assert.equal(integrationDetailTarget("?integration_error=access_denied", "", pending),
    "/settings/integrations/google-keep?integration_error=access_denied");
  // A plain list visit never jumps to a remembered integration.
  assert.equal(integrationDetailTarget("", "", pending), null);
  // Without a remembered start the result stays on the list.
  assert.equal(integrationDetailTarget("?integration_result=connected", "", null), null);
  // Stale after the server's 10-minute OAuth window; cleared once consumed.
  assert.equal(pendingConnect(store, 1_000 + 11 * 60_000), null);
  clearPendingConnect(store);
  assert.equal(pendingConnect(store, 1_000), null);
});

test("old ?integration= links open the detail page, keeping the result and hash", () => {
  assert.equal(integrationDetailTarget("", ""), null);
  assert.equal(integrationDetailTarget("?x=1", "#top"), null);
  assert.equal(integrationDetailTarget("?integration=google-keep", ""), "/settings/integrations/google-keep");
  assert.equal(
    integrationDetailTarget("?integration=google-keep&integration_result=connected", "#a"),
    "/settings/integrations/google-keep?integration_result=connected#a",
  );
  assert.equal(
    integrationDetailTarget("?integration_error=denied&integration=google-keep", ""),
    "/settings/integrations/google-keep?integration_error=denied",
  );
});

test("only Notes and Connection are integration views", () => {
  assert.ok(isIntegrationView("notes") && isIntegrationView("connection"));
  assert.equal(isIntegrationView("import"), false);
  assert.equal(isIntegrationView("keep"), false);
});
