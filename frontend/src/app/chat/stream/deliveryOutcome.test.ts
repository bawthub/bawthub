import assert from "node:assert/strict";
import test from "node:test";

import { settleOnce, type DeliveryOutcome } from "./deliveryOutcome";

test("settleOnce reports only the first outcome", () => {
  const seen: DeliveryOutcome[] = [];
  const settle = settleOnce((o) => seen.push(o));
  assert.equal(settle.settled(), false);
  settle({ ok: true, kind: "admitted" });
  settle({ ok: false, error: "late" });
  settle({ ok: true, kind: "complete" });
  assert.deepEqual(seen, [{ ok: true, kind: "admitted" }]);
  assert.equal(settle.settled(), true);
});

test("settleOnce without a callback is a safe no-op", () => {
  const settle = settleOnce();
  settle({ ok: false, error: "x" });
  assert.equal(settle.settled(), true);
});
