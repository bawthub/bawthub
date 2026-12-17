import assert from "node:assert/strict";
import test from "node:test";
import { completeItemsPrefix } from "./taskResults";

test("a cut-off list keeps only the items that arrived whole", () => {
  assert.deepEqual(completeItemsPrefix('[{"a":1},{"b":[2,3]},{"c":'), [{ a: 1 }, { b: [2, 3] }]);
  assert.deepEqual(completeItemsPrefix('["x","y\\"]","z'), ["x", 'y"]']);
});

test("a list inside an object is closed at its last whole item", () => {
  const cut = '{"nextCursor":null,"reviews":[{"id":"r1","findings":[{"f":1}]},{"id":"r2","findings":[{"f":2}';
  assert.deepEqual(completeItemsPrefix(cut), { nextCursor: null, reviews: [{ id: "r1", findings: [{ f: 1 }] }] });
});

test("no whole item, or text that is not JSON, gives null", () => {
  assert.equal(completeItemsPrefix('[{"a":'), null);
  assert.equal(completeItemsPrefix('{"a":"b"'), null);
  assert.equal(completeItemsPrefix("plain words ]"), null);
});
