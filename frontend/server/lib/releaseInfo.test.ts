import assert from "node:assert/strict";
import test from "node:test";
import { parseReleaseInfo } from "./releaseInfo";

const good = {
  schema: 1, version: "0.1.58", sourceSha: "a".repeat(40),
  workflowRunId: "123", workflowRunAttempt: "1", workflowRunUrl: "https://github.com/bawthub/bawthub/actions/runs/123",
};

test("parses the baked release manifest", () => {
  assert.deepEqual(parseReleaseInfo(JSON.stringify(good)), good);
});

test("rejects malformed or wrong-schema manifests", () => {
  assert.equal(parseReleaseInfo("not json"), null);
  assert.equal(parseReleaseInfo(JSON.stringify({ ...good, schema: 2 })), null);
  assert.equal(parseReleaseInfo(JSON.stringify({ ...good, version: 58 })), null);
});
