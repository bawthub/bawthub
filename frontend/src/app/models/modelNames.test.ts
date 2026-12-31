import assert from "node:assert/strict";
import { test } from "node:test";
import { exactNameFirst, friendlyModelName, listedModelName, sizedModelName } from "./modelNames";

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

test("another context size keeps a readable name readable (TASK-5064)", () => {
  assert.equal(sizedModelName({ id: "sample4:9b", name: "sample4:9b" }, "sample4:9b-64k"), "sample4:9b-64k");
  const model = { id: "huggingface.co/Maker/Tiny-GGUF:Tiny-Q4.gguf", name: "Tiny Q4" };
  assert.equal(sizedModelName(model, model.id), "Tiny Q4");
  assert.equal(sizedModelName(model, `${model.id}-64k`), "Tiny Q4 64k");
  assert.equal(sizedModelName({ id: `${model.id}-64k`, name: "Tiny Q4 64k" }, `${model.id}-128k`), "Tiny Q4 128k");
});
