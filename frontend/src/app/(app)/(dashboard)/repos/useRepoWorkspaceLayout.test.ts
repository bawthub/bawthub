import assert from "node:assert/strict";
import test from "node:test";

import {
  getRepoWorkspaceLayout,
  REPO_WORKSPACE_MIN_PX,
} from "./useRepoWorkspaceLayout";

test("repo workspace stays modal-first below workspace width", () => {
  assert.equal(getRepoWorkspaceLayout(REPO_WORKSPACE_MIN_PX - 1), "mobile");
});

test("repo workspace uses the roomy two-pane layout at desktop widths", () => {
  assert.equal(getRepoWorkspaceLayout(REPO_WORKSPACE_MIN_PX), "workspace");
  assert.equal(getRepoWorkspaceLayout(1568), "workspace");
});
