import assert from "node:assert/strict";
import { test } from "node:test";
import { applyImageUrlsEdit, parseImageUrlsEdit } from "./taskImageEdits";

test("no edit fields means no edit", () => {
  assert.deepEqual(parseImageUrlsEdit({}), { ok: true, value: undefined });
  assert.deepEqual(parseImageUrlsEdit({ imageUrls: ["a"] }), { ok: true, value: undefined });
});

test("an edit fills the missing side with an empty list", () => {
  assert.deepEqual(parseImageUrlsEdit({ imageUrlsAdd: ["a"] }), { ok: true, value: { add: ["a"], remove: [] } });
  assert.deepEqual(parseImageUrlsEdit({ imageUrlsRemove: ["b"] }), { ok: true, value: { add: [], remove: ["b"] } });
});

test("an edit is refused alongside a whole-list imageUrls, on bad shapes, and on overlap", () => {
  for (const body of [
    { imageUrls: [], imageUrlsAdd: ["a"] },
    { imageUrlsAdd: "a" },
    { imageUrlsAdd: [1] },
    { imageUrlsRemove: [" "] },
    { imageUrlsAdd: ["a"], imageUrlsRemove: ["a"] },
  ]) {
    assert.equal(parseImageUrlsEdit(body).ok, false, JSON.stringify(body));
  }
});

test("apply drops removed strings, appends new ones once and keeps the order", () => {
  assert.deepEqual(applyImageUrlsEdit(["a", "b", "c"], { add: ["d", "a", "d"], remove: ["b"] }), ["a", "c", "d"]);
});

test("apply reports an edit that changes nothing as null", () => {
  assert.equal(applyImageUrlsEdit(["a"], { add: ["a"], remove: ["z"] }), null);
  assert.equal(applyImageUrlsEdit([], { add: [], remove: [] }), null);
});
