import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelAccessPath, ModelEndpoint } from "../tools/api-types";
import { providerStepIssue, selectedModelIssue, setupConnectionChoices, setupRouteReady } from "./connectionValidation";

const app: ModelAccessPath = {
  id: 1, key: "openai-chatgpt-app", vendor: "openai", protocol: "responses", base_url: null,
  auth_mechanism: "oauth", engine_kind: null, system_prompt_overrides: {},
  connection: { provider_id: "chatgpt-app", label: "ChatGPT app", state: "ok", detail: null, connected: true },
  eligibility: { eligible: true, state: "ok", reason: null },
};
const offline: ModelAccessPath = {
  ...app, id: 2, key: "openai-oauth",
  connection: { provider_id: "codex", label: "Codex (ChatGPT)", state: "unconfigured", detail: "Sign in to Codex.", connected: false },
  eligibility: { eligible: false, state: "unconfigured", reason: "Sign in to Codex." },
};
const endpoint = { id: 42, access_path_key: app.key, eligibility: app.eligibility } as ModelEndpoint;

test("provider step fails closed while loading or when a lookup failed", () => {
  assert.match(providerStepIssue(null, "", null)!, /Checking/);
  assert.match(providerStepIssue([app], app.key, "Unavailable")!, /Unavailable/);
});
test("no usable route needs a connection, not all alternatives connected", () => {
  assert.match(providerStepIssue([offline], offline.key, null)!, /Connect one/);
  assert.equal(providerStepIssue([offline, app], app.key, null), null);
  assert.match(providerStepIssue([app, offline], offline.key, null)!, /Sign in to Codex/);
  assert.match(providerStepIssue([app], "", null)!, /Choose a ready/);
});
test("server verdict wins, warning routes stay usable, older connections fail closed", () => {
  assert.equal(setupRouteReady({ ...app, eligibility: { eligible: false, state: "broken", reason: "Broken" } }), false);
  assert.equal(setupRouteReady({ ...app, eligibility: { eligible: true, state: "warning", reason: "Low balance" } }), true);
  assert.equal(setupRouteReady({ ...offline, eligibility: undefined }), false);
  assert.equal(setupRouteReady({ ...app, eligibility: undefined }), true);
});
test("first bot validates its selected model, not a disconnected alternative", () => {
  assert.equal(selectedModelIssue(42, [endpoint], [offline, app], null), null);
  assert.match(selectedModelIssue(42, undefined, [app], null)!, /Checking/);
  assert.match(selectedModelIssue(42, [], [app], null)!, /no longer available/);
  assert.match(selectedModelIssue(42, [endpoint], [app], "Lookup failed")!, /Lookup failed/);
});
test("late disconnect blocks completion; reconnect recovers the same draft selection", () => {
  const disconnected = { ...app, eligibility: { eligible: false, state: "broken", reason: "Reconnect ChatGPT." } };
  assert.equal(selectedModelIssue(42, [endpoint], [disconnected, offline], null), "Reconnect ChatGPT.");
  assert.equal(selectedModelIssue(42, [endpoint], [app, offline], null), null);
  assert.equal(selectedModelIssue(42, [{ ...endpoint, eligibility: disconnected.eligibility }], [app], null), "Reconnect ChatGPT.");
});

test("Setup shows each provider connection once", () => {
  const route = (key: string, provider: string, eligible: boolean): ModelAccessPath => ({
    ...app, key, connection: { provider_id: provider, label: provider, state: "ok", detail: null, connected: eligible },
    eligibility: { eligible, state: eligible ? "ok" : "unconfigured", reason: null },
  });
  const paths = [route("router-a", "router", false), route("router-b", "router", true), route("solo", "solo", true)];
  assert.deepEqual(setupConnectionChoices(paths, "").map((p) => p.key), ["router-b", "solo"]);
  assert.deepEqual(setupConnectionChoices(paths, "router-a").map((p) => p.key), ["router-a", "solo"]);
});

test("subscription-only installs need a background model; a ready API-key route covers it", async () => {
  const { needsBackgroundModel } = await import("./connectionValidation");
  assert.equal(needsBackgroundModel(null), false);
  assert.equal(needsBackgroundModel([offline]), false);
  assert.equal(needsBackgroundModel([app]), true);
  const keyed: ModelAccessPath = { ...app, id: 3, key: "openrouter", auth_mechanism: "api-key", billing_mode: "metered" };
  assert.equal(needsBackgroundModel([app, keyed]), false);
  assert.equal(needsBackgroundModel([app, { ...keyed, eligibility: { eligible: false, state: "broken", reason: "x" } }]), true);
});
