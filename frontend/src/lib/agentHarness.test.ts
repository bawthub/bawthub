import assert from "node:assert/strict";
import { test } from "node:test";
import { isModelCompatibleWithBackend, providerForModel, proxyProviderPrefix } from "./agentHarness";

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

test("chat bots follow the server's runtime list, so API-key Anthropic routes are pickable", () => {
  // API-key Anthropic route: typed claude-code for the bridge, but chat serves it too.
  assert.equal(isModelCompatibleWithBackend("claude-code", null, ["chat", "claude-code"]), true);
  // OAuth/subscription route stays agent-bridge only.
  assert.equal(isModelCompatibleWithBackend("claude-code", null, ["claude-code"]), false);
  // Agent backends keep gating on type, whatever the list says.
  assert.equal(isModelCompatibleWithBackend("claude-code", "claude-code", ["chat"]), true);
  assert.equal(isModelCompatibleWithBackend("openai", "claude-code", ["chat"]), false);
  // Older servers without the list keep the type rule.
  assert.equal(isModelCompatibleWithBackend("claude-code", null), false);
  assert.equal(isModelCompatibleWithBackend("openai", null, null), true);
});
