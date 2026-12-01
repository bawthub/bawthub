import assert from "node:assert/strict";
import test from "node:test";
import { unauthenticatedSubjectPolicy } from "./subject";

test("policy defaults by environment and fails closed on unknown values", () => {
  assert.equal(unauthenticatedSubjectPolicy({ NODE_ENV: "production" }), "anonymous");
  assert.equal(unauthenticatedSubjectPolicy({ NODE_ENV: "development" }), "selected-subject");
  assert.equal(unauthenticatedSubjectPolicy({ NODE_ENV: "production", BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY: "selected-subject" }), "selected-subject");
  assert.equal(unauthenticatedSubjectPolicy({ NODE_ENV: "development", BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY: "anonymous" }), "anonymous");
  assert.equal(unauthenticatedSubjectPolicy({ NODE_ENV: "development", BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY: "bogus" }), "anonymous");
});
