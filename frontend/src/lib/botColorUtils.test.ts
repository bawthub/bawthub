import assert from "node:assert/strict";
import test from "node:test";

import { buildColorMap, mergeColorOptions } from "./botColorUtils";

test("semantic profile colors remain renderable without database mappings", () => {
  const map = buildColorMap([]);
  assert.equal(map.emerald.hex, "#059669");
  assert.equal(map.sky.hex, "#0284c7");
  assert.equal(map.slate.hex, "#64748b");
});

test("database palette mappings override semantic defaults", () => {
  const records = mergeColorOptions([
    { richName: "emerald", label: "Custom Emerald", hex: "#123456", sortOrder: 4 },
  ]);
  const emerald = records.find((record) => record.richName === "emerald");
  assert.deepEqual(emerald, {
    richName: "emerald",
    label: "Custom Emerald",
    hex: "#123456",
    sortOrder: 4,
  });
  assert.equal(buildColorMap(records).emerald.hex, "#123456");
});

test("raw hex assignments derive a palette without a named mapping", async () => {
  const { getPalette } = await import("./botColorUtils");
  const palette = getPalette(buildColorMap([]), "#123456");
  assert.equal(palette.hex, "#123456");
  assert.equal(palette.bubbleBg, "#123456");
});
