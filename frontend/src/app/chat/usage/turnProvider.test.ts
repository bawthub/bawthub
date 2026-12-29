import assert from "node:assert/strict";
import test from "node:test";

import { accessPathKey, turnProviderFromAccess, turnProviderLabel } from "./turnProvider";

test("access-path key comes only from an endpoint ref", () => {
  assert.equal(accessPathKey("gpt-6-sol@openai-oauth"), "openai-oauth");
  assert.equal(accessPathKey("openai_chatgpt/gpt-6-sol"), null);
  assert.equal(accessPathKey(null), null);
});

test("a frozen access path formats through the shared route labels", () => {
  assert.deepEqual(
    turnProviderFromAccess({ vendor: "openai", protocol: "responses", auth_mechanism: "oauth" }),
    { vendor: "openai", name: "OpenAI", route: "Subscription", key: null, billingMode: "unknown" },
  );
  assert.equal(
    turnProviderFromAccess({ vendor: "local", protocol: "chat-completions", engine_kind: "vllm" }).route,
    "vLLM",
  );
});

test("an Ollama Cloud turn is named for where it ran, a local one as before", () => {
  const ollama = { key: "ollama", vendor: "local", protocol: "chat-completions", engine_kind: "ollama" };
  const cloud = turnProviderFromAccess(ollama, "big-120b-cloud@ollama");
  assert.equal(cloud.vendor, "ollama-cloud");
  assert.equal(turnProviderLabel(cloud), "Ollama Cloud");
  assert.equal(turnProviderLabel(turnProviderFromAccess(ollama, "small-8b@ollama")), "Local · Ollama");
});
