import assert from "node:assert/strict";
import test from "node:test";

import type { ModelAccessPath, ModelEndpoint } from "@/app/tools/api";
import { selectProviderAccessPath } from "./modelCatalogSelection";

function access(key: string): ModelAccessPath {
  return {
    id: key === "openai-api" ? 1 : 2,
    key,
    vendor: "openai",
    protocol: key === "openai-api" ? "chat-completions" : "responses",
    base_url: null,
    auth_mechanism: key === "openai-api" ? "api-key" : "oauth",
    engine_kind: null,
    system_prompt_overrides: {},
  };
}

function endpoint(accessPathKey: string): ModelEndpoint {
  return {
    id: 20,
    model_id: 10,
    access_path_id: 2,
    model_key: "gpt-5.6-sol",
    model_vendor: "openai",
    display_name: "GPT 5.6 Sol",
    access_path_key: accessPathKey,
    access_vendor: "openai",
    protocol: "responses",
    base_url: null,
    auth_mechanism: "oauth",
    engine_kind: null,
    upstream_model_id: "gpt-5.6-sol",
    serving_config: {},
    context_window_override: null,
    tool_support_override: null,
    pricing: null,
    legacy_type: null,
  };
}

test("selectProviderAccessPath prefers the setup used by displayed models", () => {
  const api = access("openai-api");
  const oauth = access("openai-oauth");

  assert.equal(
    selectProviderAccessPath([api, oauth], [endpoint("openai-oauth")]),
    oauth,
  );
});

test("selectProviderAccessPath falls back to the first provider setup", () => {
  const api = access("openai-api");
  const oauth = access("openai-oauth");

  assert.equal(selectProviderAccessPath([api, oauth], []), api);
});
