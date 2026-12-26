import assert from "node:assert/strict";
import test from "node:test";

import type { TrackedRepoWithSummary } from "./api";
import {
  normalizeRequestedFile,
  resolveRequestedRepo,
} from "./querySelection";

const repo: TrackedRepoWithSummary = {
  id: "repo-1",
  name: "BawtHub",
  path: "projects/bawthub",
  createdAt: "2026-08-01T00:00:00Z",
  summary: {},
};

test("resolveRequestedRepo accepts id, name, tracked path, or path basename", () => {
  for (const requested of ["repo-1", "bawthub", "projects/bawthub"]) {
    assert.equal(resolveRequestedRepo([repo], requested), repo);
  }
  assert.equal(resolveRequestedRepo([repo], "missing"), null);
});

test("normalizeRequestedFile preserves relative paths and strips absolute repo roots", () => {
  assert.equal(normalizeRequestedFile("./src/app.tsx", repo), "src/app.tsx");
  assert.equal(
    normalizeRequestedFile("/home/example/dev/projects/bawthub/src/app.tsx", repo),
    "src/app.tsx",
  );
  assert.equal(
    normalizeRequestedFile("~/dev/projects/bawthub/src/app.tsx", repo),
    "src/app.tsx",
  );
  assert.equal(normalizeRequestedFile("/tmp/other/src/app.tsx", repo), null);
});
