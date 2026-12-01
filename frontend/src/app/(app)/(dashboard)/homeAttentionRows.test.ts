import { strict as assert } from "node:assert";
import { test } from "node:test";
import { groupRowsByBot } from "./homeAttentionRows";

test("cross-bot hydration scopes rows to configured agent buckets", () => {
  const rows = [
    { id: "a", bot_id: "alpha" },
    { id: "b", bot_id: "beta" },
    { id: "c", bot_id: "alpha" },
    { id: "unknown", bot_id: "other" },
    { id: "unscoped" },
  ];
  const groups = groupRowsByBot(rows, ["alpha", "beta", "empty"]);
  assert.deepEqual([...groups.entries()], [
    ["alpha", [rows[0], rows[2]]],
    ["beta", [rows[1]]],
    ["empty", []],
  ]);
});
