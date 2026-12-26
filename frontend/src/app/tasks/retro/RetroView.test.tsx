import assert from "node:assert/strict";
import test from "node:test";
import { retroCoverageNote, retroMoney } from "./RetroView";

test("money shows cents, tiny amounts as <$0.01, and coverage only when partial", () => {
  assert.equal(retroMoney(7.5039), "$7.50");
  assert.equal(retroMoney(0.004), "<$0.01");
  assert.equal(retroMoney(0), "$0.00");
  assert.equal(retroMoney(null), "Unmeasured");
  assert.equal(retroCoverageNote(27, 32), "27/32 turns measured");
  assert.equal(retroCoverageNote(32, 32), null);
});
