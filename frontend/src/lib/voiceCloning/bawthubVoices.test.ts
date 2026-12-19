import assert from "node:assert/strict";
import test from "node:test";
import { availableBawthubVoices, currentDefaultVoice } from "./bawthubVoices";

test("only the shipped voices present in the catalog, female first", () => {
  const catalog = [{ id: "alba" }, { id: "pocket:bawthub-male" }, { id: "bawthub-male" }, { id: "pocket:bawthub-female" }];
  assert.deepEqual(availableBawthubVoices(catalog).map((v) => v.id), ["pocket:bawthub-female", "pocket:bawthub-male"]);
  assert.deepEqual(availableBawthubVoices([{ id: "pocket:bawthub-male" }]).map((v) => v.label), ["BawtHub Male"]);
  assert.deepEqual(availableBawthubVoices([]), []);
});

test("the global default voice reads as a string or empty", () => {
  assert.equal(currentDefaultVoice({ settings: [{ key: "default_voice", value: "pocket:bawthub-male" }] }), "pocket:bawthub-male");
  assert.equal(currentDefaultVoice({ settings: [{ key: "default_voice", value: 3 }] }), "");
  assert.equal(currentDefaultVoice({ settings: [] }), "");
  assert.equal(currentDefaultVoice(undefined), "");
});
