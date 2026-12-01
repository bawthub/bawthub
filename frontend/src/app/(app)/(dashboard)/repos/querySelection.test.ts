import assert from "node:assert/strict";
import test from "node:test";

import type { RepoFileEntry, TrackedRepoWithSummary } from "./api";
import {
  normalizeRequestedFile,
  parseRepoQuery,
  resolveRequestedFile,
  resolveRequestedRepo,
} from "./querySelection";

const repo: TrackedRepoWithSummary = {
  id: "repo-1",
  name: "BawtHub",
  path: "projects/bawthub",
  createdAt: "2026-08-01T00:00:00Z",
  summary: {},
};

const files: RepoFileEntry[] = [
  { path: "src/app.tsx", status: "M", staged: false, submodule: false, added: 1, deleted: 1 },
];

test("parseRepoQuery trims optional repository and file parameters", () => {
  assert.deepEqual(parseRepoQuery(new URLSearchParams("repo=%20BawtHub%20&file=%20src%2Fapp.tsx%20")), {
    repo: "BawtHub",
    file: "src/app.tsx",
  });
});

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

test("resolveRequestedFile only returns a file still present in the live status", () => {
  assert.equal(resolveRequestedFile(files, "src/app.tsx", repo), files[0]);
  assert.equal(resolveRequestedFile(files, "src/stale.ts", repo), null);
});
