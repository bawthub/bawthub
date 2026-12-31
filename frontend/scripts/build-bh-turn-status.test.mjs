import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { bundle, OUTPUT } from "./build-bh-turn-status.mjs";

// Some test images hold only frontend/.
test("bh chat's copy of the turn status words is current", { skip: !existsSync(OUTPUT) && "no deploy/ here" }, async () => {
  assert.equal(await bundle(), readFileSync(OUTPUT, "utf8"), "run: node scripts/build-bh-turn-status.mjs");
});
