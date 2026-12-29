import assert from "node:assert/strict";
import { test } from "node:test";
import { exactNameFirst, friendlyModelName, listedModelName } from "./modelNames";

test("a search lists the model called exactly that first, and leaves the rest in order (TASK-4639)", () => {
  const ids = ["acme/acme-v4-1214", "acme/acme-v4:batch", "acme/acme-v4", "other/acme-v4-pro"];
  const sorted = (query: string) => exactNameFirst(ids, query, (id) => [id, friendlyModelName(id)]);
  const first = ["acme/acme-v4", "acme/acme-v4-1214", "acme/acme-v4:batch", "other/acme-v4-pro"];
  for (const query of ["Acme V4", " acme-v4 ", "acme/acme-v4"]) assert.deepEqual(sorted(query), first, query);
  for (const query of ["", "acme"]) assert.deepEqual(sorted(query), ids, query);
});

test("a listed model uses the server's name, or one made from its ID (TASK-3851, TASK-4234)", () => {
  assert.equal(listedModelName({ id: "acme/acme-v4.1-flash", name: "ACME V4.1 Flash" }), "ACME V4.1 Flash");
  assert.equal(listedModelName({ id: "acme/acme-v4.1-flash" }), "Acme V4.1 Flash");
  assert.equal(friendlyModelName("openai/gpt-6.3-astra"), "GPT 6.3 Astra", "one spelling (TASK-4306)");
  assert.equal(friendlyModelName("Model-Q4_K_M.gguf"), "Model Q4 K M");
});
