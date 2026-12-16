import assert from "node:assert/strict";
import { test } from "node:test";
import { unknownCapabilities } from "./capabilities";

test("unknownCapabilities flags only tokens the registry lacks, in saved order", () => {
  const known = [{ slug: "coordinate", description: "" }, { slug: "review", description: "" }];
  assert.deepEqual(unknownCapabilities(["cordinate", "review", "zeta"], known), ["cordinate", "zeta"]);
  assert.deepEqual(unknownCapabilities([], known), []);
});
