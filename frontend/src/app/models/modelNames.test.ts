import assert from "node:assert/strict";
import { test } from "node:test";
import { friendlyModelName, listedModelName } from "./modelNames";

test("a listed model uses the server's name, or one made from its ID (TASK-3851, TASK-4234)", () => {
  assert.equal(listedModelName({ id: "acme/acme-v4.1-flash", name: "ACME V4.1 Flash" }), "ACME V4.1 Flash");
  assert.equal(listedModelName({ id: "acme/acme-v4.1-flash" }), "Acme V4.1 Flash");
  assert.equal(friendlyModelName("openai/gpt-6.3-astra"), "GPT 6.3 Astra", "one spelling (TASK-4306)");
  assert.equal(friendlyModelName("Model-Q4_K_M.gguf"), "Model Q4 K M");
});
