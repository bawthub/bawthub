import assert from "node:assert/strict";
import test from "node:test";
import { createLatestGate } from "./latestOnly";

test("an older read that finishes last doesn't overwrite the newer result", async () => {
  const gate = createLatestGate();
  let state = "initial";
  const read = async (value: string, delay: number) => {
    const isCurrent = gate();
    await new Promise((r) => setTimeout(r, delay));
    if (isCurrent()) state = value;
  };
  const older = read("older (cloning off)", 30);
  const newer = read("newer (cloning on)", 5);
  await Promise.all([older, newer]);
  assert.equal(state, "newer (cloning on)");
});
