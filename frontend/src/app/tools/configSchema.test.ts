import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { settingAppliesTo } from "./configSchema";
import type { ConfigSchemaEntry } from "@/lib/api-types";

function entry(applies_to: ConfigSchemaEntry["applies_to"]): ConfigSchemaEntry {
  return {
    type: "bool", applies_to, storage: "runtime_setting", label: "", help: "",
    default: false, legacy_keys: [],
  } as ConfigSchemaEntry;
}

describe("settingAppliesTo", () => {
  const schema = { working_memory_enabled: entry(["agent"]), both: entry(["chat", "agent"]) };

  it("follows the registry's applies_to", () => {
    assert.equal(settingAppliesTo(schema, "working_memory_enabled", "agent"), true);
    assert.equal(settingAppliesTo(schema, "working_memory_enabled", "chat"), false);
    assert.equal(settingAppliesTo(schema, "both", "chat"), true);
  });

  it("shows unknown keys and the no-schema case", () => {
    assert.equal(settingAppliesTo(schema, "not_registered", "chat"), true);
    assert.equal(settingAppliesTo(null, "working_memory_enabled", "chat"), true);
    assert.equal(settingAppliesTo(undefined, "working_memory_enabled", "chat"), true);
  });
});
