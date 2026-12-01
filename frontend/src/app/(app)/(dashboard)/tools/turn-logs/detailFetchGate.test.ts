import { strict as assert } from "node:assert";
import { test } from "node:test";
import { detailFetchGate } from "./detailFetchGate";

test("TASK-2227: an explicit detail load is not repeated by the selection effect", () => {
  const gate = detailFetchGate();
  let requests = 0;
  const select = (id: string) => {
    // Click / j / k path: explicit load, then the effect sees the new id.
    gate.claim(id); requests++;
    if (gate.shouldFetchOnSelect(id)) requests++;
  };
  select("t1");
  select("t2");
  assert.equal(requests, 2);
});

test("TASK-2227: selection-only changes still fetch once, and reselect after close refetches", () => {
  const gate = detailFetchGate();
  assert.equal(gate.shouldFetchOnSelect("t1"), true);
  assert.equal(gate.shouldFetchOnSelect("t1"), false);
  assert.equal(gate.shouldFetchOnSelect(null), false);
  assert.equal(gate.shouldFetchOnSelect("t1"), true);
});
