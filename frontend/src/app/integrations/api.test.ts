import assert from "node:assert/strict";
import test from "node:test";
import { integrationError, integrationsApi } from "./api";

test("integration API keeps settings, redirect start and disconnect separate from providers", async (t) => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ integrations: [], authorization_url: "https://accounts.google.com/o/oauth2/v2/auth" });
  });
  assert.deepEqual(await integrationsApi.list(), []);
  await integrationsApi.configure("google-keep", { client_id: "id", client_secret: "secret", redirect_uri: "https://app.example.com/api/chat/proxy/v1/integrations/google-keep/callback" });
  await integrationsApi.connect("google-keep", "/setup");
  await integrationsApi.disconnect("google-keep");
  assert.equal(calls[1].init?.method, "PUT");
  assert.equal(calls[2].url, "/api/chat/proxy/v1/integrations/google-keep/connect");
  assert.deepEqual(JSON.parse(String(calls[2].init?.body)), { return_to: "/setup" });
  assert.equal(calls[3].init?.method, "DELETE");
});

test("Workspace configuration and verification use dedicated endpoints", async (t) => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init }); return Response.json({});
  });
  await integrationsApi.configureWorkspace("google-keep", { subject: "operator@example.com", service_account_json: "key-json" });
  await integrationsApi.verifyWorkspace("google-keep");
  assert.equal(calls[0].url, "/api/chat/proxy/v1/integrations/google-keep/workspace");
  assert.equal(calls[0].init?.method, "PUT");
  assert.equal(calls[1].url, "/api/chat/proxy/v1/integrations/google-keep/workspace/verify");
  assert.equal(calls[1].init?.method, "POST");
  assert.match(integrationError("workspace_delegation_denied"), /numeric client ID/);
  assert.match(integrationError("workspace_required"), /not a personal Gmail/);
});

test("scope failures explain read/write delegation instead of another blind retry", () => {
  assert.match(integrationError("missing_keep_scope"), /read\/write/);
  assert.match(integrationError("google_scope_not_authorized"), /Manage domain-wide delegation/);
  assert.match(integrationError("google_scope_not_authorized"), /Configured apps is not enough/);
  assert.match(integrationError("offline_access_required"), /No new connection was saved/);
  assert.match(integrationError("keep_api_disabled"), /disabled or has never been used/);
  assert.match(integrationError("keep_scope_insufficient"), /insufficient Keep token permissions/);
  assert.match(integrationError("keep_organization_policy_denied"), /organization security policy/);
  assert.match(integrationError("keep_account_unavailable"), /unavailable or not enabled/);
  assert.match(integrationError("keep_access_denied"), /without a recognized specific cause/);
});

test("upstream failure text is not reflected into UI", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "SECRET" }, { status: 400 }));
  await assert.rejects(integrationsApi.list(), /integration request failed/);
  assert.doesNotMatch(integrationError("SECRET"), /SECRET/);
  assert.match(integrationError("keep_access_denied"), /Workspace edition eligibility/);
});


test("the app server's refusals are worded by code, or by its own sentence when this list has none", async (t) => {
  const refuse = (code: string, error: string) => t.mock.method(globalThis, "fetch", async () => Response.json({ error, code, detail: error }, { status: 403 }));
  refuse("admin_required", "Only an admin can do this");
  await assert.rejects(integrationsApi.list(), /Only an admin can change integrations\. Nothing was saved/);
  refuse("person_required", "A person must do this");
  await assert.rejects(integrationsApi.list(), /A person must do this/);
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "invalid_url" }, { status: 422 }));
  await assert.rejects(integrationsApi.list(), /Use a full http/);
});
