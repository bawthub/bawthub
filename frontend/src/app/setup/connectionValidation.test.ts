import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelAccessPath, ModelEndpoint } from "@/lib/api-types";
import { selectedModelIssue, setupRouteReady } from "./connectionValidation";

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
