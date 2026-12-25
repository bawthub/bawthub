import assert from "node:assert/strict";
import test from "node:test";
import { capEntries } from "./capEntries";

test("drops the oldest entries past the cap and leaves a map that fits alone", () => {
  const fits = { a: 1, b: 2 };
  assert.equal(capEntries(fits, 2), fits);
  assert.deepEqual(capEntries({ a: 1, b: 2, c: 3 }, 2), { b: 2, c: 3 });
});

test("an entry to keep stays however old, and the next oldest goes instead", () => {
  assert.deepEqual(capEntries({ live: 0, b: 2, c: 3 }, 2, (v) => v === 0), { live: 0, c: 3 });
  assert.deepEqual(capEntries({ a: 0, b: 0 }, 1, (v) => v === 0), { a: 0, b: 0 });
});
