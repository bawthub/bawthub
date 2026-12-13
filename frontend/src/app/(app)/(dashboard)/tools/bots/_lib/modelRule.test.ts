import { strict as assert } from "node:assert";
import { test } from "node:test";
import { missingModel, modelOptional } from "./modelRule";

test("TASK-3185: only a bot tagged external and inactive may have no model", () => {
  const form = { agent_backend: "claude-code", endpoint_id: null };
  assert.equal(modelOptional({ tags: ["external", "inactive"] }), true);
  assert.equal(missingModel({ ...form, tags: ["inactive", "external", "private"] }), null);
  assert.match(missingModel({ ...form, tags: ["external"] }) ?? "", /model/);
  assert.match(missingModel({ ...form, tags: null }) ?? "", /model/);
  assert.equal(missingModel({ ...form, endpoint_id: 3, tags: [] }), null);
});
