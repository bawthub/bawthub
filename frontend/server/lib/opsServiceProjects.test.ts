import assert from "node:assert/strict";
import { test } from "node:test";
import { opsServiceProjects } from "./opsServiceProjects";

test("canonical projects match exactly; a worker project's prefix never qualifies", () => {
  const allowed = opsServiceProjects({});
  assert.deepEqual([...allowed], ["bawthub", "llm-bawt"]);
  assert.equal(allowed.has("llm-bawt-ops-worker"), false);
  assert.equal(allowed.has("t1124"), false);
});

test("tenant name is its own project, not a literal first-party project", () => {
  assert.deepEqual([...opsServiceProjects({ TENANT_NAME: "tenant-e2e" })], ["tenant-e2e"]);
  assert.deepEqual([...opsServiceProjects({ COMPOSE_PROJECT_NAME: "renamed" })], ["renamed"]);
  assert.deepEqual([...opsServiceProjects({ TENANT_NAME: "chosen", COMPOSE_PROJECT_NAME: "ignored" })], ["chosen"]);
});

test("configured project list overrides defaults and rejects invalid values", () => {
  assert.deepEqual([...opsServiceProjects({ BAWTHUB_DOCKER_PROJECTS: " own , runtime-other,own " })], ["own", "runtime-other"]);
  for (const value of [" ", "bawthub,", "bawthub,,other", "other.project", "../bawthub", "Bad"]) {
    assert.throws(() => opsServiceProjects({ BAWTHUB_DOCKER_PROJECTS: value }), /BAWTHUB_DOCKER_PROJECTS/);
  }
  assert.deepEqual(opsServiceProjects({ BAWTHUB_DOCKER_PROJECTS: "" }), opsServiceProjects({}));
  assert.throws(() => opsServiceProjects({ TENANT_NAME: "bad name" }), /Compose project name/);
});
