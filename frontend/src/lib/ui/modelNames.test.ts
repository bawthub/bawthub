import assert from "node:assert/strict";
import { test } from "node:test";
import { friendlyModelName, suggestedModelName } from "./modelNames";

test("an OpenRouter model is suggested under its own name, without the vendor (TASK-3851)", () => {
  assert.equal(suggestedModelName("openrouter", "acme/acme-v4.1-flash", "ACME: ACME V4.1 Flash"), "ACME V4.1 Flash");
  assert.equal(suggestedModelName("openrouter", "acme/acme-v4.1-flash", ""), "Acme V4.1 Flash");
  assert.equal(suggestedModelName("ollama", "qwen:8b", "8B, 5 GB"), "Qwen:8b");
  assert.equal(friendlyModelName("Model-Q4_K_M.gguf"), "Model Q4 K M");
});
