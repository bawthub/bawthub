import assert from "node:assert/strict";
import test from "node:test";
import { workspaceLineChanges } from "./workspaceDiffChanges";

test("workspaceLineChanges numbers the same consecutive change blocks the viewer renders", () => {
  const changes = workspaceLineChanges(
    "alpha\nbeta\ngamma\ndelta\n",
    "ALPHA\nbeta\ngamma\nDELTA\n",
  );
  assert.deepEqual([...new Set(changes.map((change) => change.hunk))], [1, 2]);
  assert.deepEqual(changes.filter((change) => change.hunk === 1).map((change) => change.line), [1, 1]);
  assert.deepEqual(changes.filter((change) => change.hunk === 2).map((change) => change.line), [4, 4]);
});
