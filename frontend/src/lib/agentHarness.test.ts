import assert from "node:assert/strict";
import { test } from "node:test";
import { providerForModel, proxyProviderPrefix } from "./agentHarness";

test("proxy prefix mirrors llm-bawt ModelCatalog._provider_prefix", () => {
  const cases: Array<[string, string, string, string | null]> = [
    ["openai-oauth", "openai", "responses", "openai_chatgpt"],
    ["openai-chatgpt-app", "openai", "responses", "chatgpt_app"],
    ["openai-responses", "openai", "responses", "openai"],
    ["some-openai-path", "openai", "chat-completions", null],
    ["xai-api", "xai", "responses", "xai"],
    ["kimi-coding", "kimi", "anthropic-messages", "kimi_coding"],
    ["ollama-anthropic", "local", "anthropic-messages", "local"],
    ["ollama", "local", "chat-completions", null],
    ["anthropic-oauth", "anthropic", "anthropic-messages", null],
  ];
  for (const [access_path_key, access_vendor, protocol, expected] of cases) {
    assert.equal(proxyProviderPrefix({ access_path_key, access_vendor, protocol }), expected, access_path_key);
  }
});

test("new proxy prefixes bucket to their display provider", () => {
  assert.equal(providerForModel({ type: "claude-code", model_id: "chatgpt_app/gpt-5" }), "openai");
  assert.equal(providerForModel({ type: "claude-code", model_id: "local/qwen" }), "local");
});
