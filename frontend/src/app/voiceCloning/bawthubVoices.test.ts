import assert from "node:assert/strict";
import test from "node:test";
import { isBuiltInPocketVoice } from "./bawthubVoices";

test("only the voices that ship with BawtHub or Pocket count as built in", () => {
  for (const id of ["alba", "pocket:bawthub-female", "pocket:bawthub-male"]) assert.ok(isBuiltInPocketVoice(id), id);
  assert.ok(!isBuiltInPocketVoice("pocket:my-recording"));
});
