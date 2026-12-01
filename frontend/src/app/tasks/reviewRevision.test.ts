import assert from "node:assert/strict";
import test from "node:test";
import { descriptionReviewRevision } from "./reviewRevision";

test("reviews keep an exact description digest across revision rounds", async () => {
  assert.equal(await descriptionReviewRevision(null), undefined);
  assert.equal(await descriptionReviewRevision(""),
    "description:sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.notEqual(await descriptionReviewRevision("Revision 4"), await descriptionReviewRevision("Revision 4.1"));
});
