import assert from "node:assert/strict";
import test from "node:test";

import { defaultTtlLabel, planCacheTtlSave } from "./PromptCacheTtlControl";
import { TTL_INHERIT, TTL_STORED } from "@/app/(app)/(dashboard)/tools/bots/_lib/promptCacheTtl";

test("Default deletes an existing bot row and is a no-op without one", () => {
  assert.deepEqual(planCacheTtlSave({ value: "1h" }, TTL_INHERIT), { action: "delete" });
  assert.deepEqual(planCacheTtlSave(null, TTL_INHERIT), { action: "none" });
});

test("a TTL writes only when the fresh row differs", () => {
  assert.deepEqual(planCacheTtlSave(null, "1h"), { action: "set", value: "1h" });
  assert.deepEqual(planCacheTtlSave({ value: "5m" }, "1h"), { action: "set", value: "1h" });
  assert.deepEqual(planCacheTtlSave({ value: "1h" }, "1h"), { action: "none" });
  assert.deepEqual(planCacheTtlSave({ value: "weird" }, "5m"), { action: "set", value: "5m" });
});

test("unrecognized choices and the stored sentinel never write", () => {
  assert.deepEqual(planCacheTtlSave({ value: "weird" }, TTL_STORED), { action: "none" });
  assert.deepEqual(planCacheTtlSave(null, "2h"), { action: "none" });
});

test("Default label shows the resolved global", () => {
  assert.equal(defaultTtlLabel({ value: "5m" }), "Default (5m)");
  assert.equal(defaultTtlLabel(null), "Default");
  assert.equal(defaultTtlLabel({ value: "bogus" }), "Default");
});
