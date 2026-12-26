import assert from "node:assert/strict";
import test from "node:test";

import { imageActionSpec, operationBody, rollbackFor, type Operation } from "./opsApi";

const op = (slug: string, spec: unknown): Operation =>
  ({ slug, command_script: typeof spec === "string" ? spec : JSON.stringify(spec) }) as Operation;

const deploy = op("x.deploy", { action: "deploy_image", container_name: "prod-1" });
const rollback = op("x.rollback", { action: "rollback_image", container_name: "prod-1" });
const otherRollback = op("y.rollback", { action: "rollback_image", container_name: "other-1" });
const restart = op("x.restart", { action: "restart", container_name: "prod-1" });

test("imageActionSpec recognises only fixed image actions", () => {
  assert.deepEqual(imageActionSpec(deploy), { action: "deploy_image", container_name: "prod-1" });
  assert.equal(imageActionSpec(restart), null);
  assert.equal(imageActionSpec(op("bad", "not json")), null);
});

test("rollbackFor matches the rollback op for the same container only", () => {
  assert.equal(rollbackFor(deploy, [restart, otherRollback, rollback]), rollback);
  assert.equal(rollbackFor(deploy, [restart, otherRollback]), null);
  assert.equal(rollbackFor(restart, [rollback]), null);
});

test("catalog approval edits preserve explicit false and omit unchanged fields", () => {
  assert.deepEqual(operationBody({ slug: "sample.restart", approval_required: false,
    approval_prompt_prefix: "Restart the sample?" }), {
    slug: "sample.restart", approval_required: false, approval_prompt_prefix: "Restart the sample?",
  });
  const original = { slug: "sample.restart", approval_required: true, approval_prompt_prefix: "Restart?" };
  assert.deepEqual(operationBody({ ...original, approval_required: false }, original), { approval_required: false });
  assert.deepEqual(operationBody(original, original), {});
});
