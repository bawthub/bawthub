import assert from "node:assert/strict";
import test from "node:test";
import { dockRepos, fitDockRepos, resolveRepoScope } from "./dockRepos";
import type { ChangedFileEntry } from "./types";

const file = (repo: string, path: string, additions = 1, deletions = 0): ChangedFileEntry => ({
  turn_id: "t", repo_key: repo, repo_label: repo, path, change_kind: "modified", additions, deletions,
  binary: false, truncated: false, has_content: true,
});

const repos = dockRepos([
  file("web-app", "a.ts", 10, 2), file("api-server", "b.py", 4), file("web-app", "c.ts", 5, 1), file("docs", "d.md", 0, 3),
]);

test("files are summed per repository, in the order they first appear", () => {
  assert.deepEqual(repos.map(({ label, files, additions, deletions }) => [label, files, additions, deletions]), [
    ["web-app", 2, 15, 3], ["api-server", 1, 4, 0], ["docs", 1, 0, 3],
  ]);
});

test("repositories that do not fit drop off the end, but one always stays", () => {
  assert.deepEqual(fitDockRepos(repos, 1300), { count: 3, stacked: false });
  assert.deepEqual(fitDockRepos(repos, 600), { count: 3, stacked: true });
  assert.deepEqual(fitDockRepos(repos, 300), { count: 2, stacked: true });
  assert.deepEqual(fitDockRepos(repos, 40), { count: 1, stacked: true });
});

test("a repo filter survives its key changing when the reply is saved", () => {
  assert.equal(resolveRepoScope(repos, { key: "live-key", label: "docs" })?.label, "docs");
  assert.equal(resolveRepoScope(repos, { key: "gone", label: "gone" }), null);
  assert.equal(resolveRepoScope(repos, null), null);
});
