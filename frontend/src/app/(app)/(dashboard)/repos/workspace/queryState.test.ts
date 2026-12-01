import assert from "node:assert/strict";
import test from "node:test";
import { parseWorkspaceQuery, serializeWorkspaceQuery } from "./queryState";

test("legacy repo/file links imply repository lens", () => {
  const query = parseWorkspaceQuery(new URLSearchParams("repo=bawthub&file=src/a.ts"));
  assert.equal(query.lens, "repo");
  assert.equal(query.repo, "bawthub");
  assert.equal(query.file, "src/a.ts");
});

test("explicit lens and staged selection round trip", () => {
  const query = parseWorkspaceQuery(new URLSearchParams("view=task&task=TASK-729&repo=repo-1&file=src/a.ts&staged=1"));
  assert.equal(query.lens, "task");
  assert.equal(query.staged, true);
  const url = serializeWorkspaceQuery(query);
  assert.match(url, /view=task/);
  assert.match(url, /task=TASK-729/);
  assert.match(url, /staged=1/);
});

test("unknown views fall back to all repos", () => {
  assert.equal(parseWorkspaceQuery(new URLSearchParams("view=banana")).lens, "all");
});
