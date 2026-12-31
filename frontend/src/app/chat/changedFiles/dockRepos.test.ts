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

const drawn = { texts: [150, 130, 100], fullStacked: false, wasStacked: false };

test("repositories that do not fit drop off the end, but one always stays", () => {
  assert.deepEqual(fitDockRepos(repos, 300, drawn), { count: 2, layout: "stacked" });
  assert.deepEqual(fitDockRepos(repos, 40, drawn), { count: 1, layout: "stacked" });
});

test("one line whenever every repository fits on it, however little room each has", () => {
  assert.deepEqual(fitDockRepos(repos, 455, drawn), { count: 3, layout: "line" });
  assert.deepEqual(fitDockRepos(repos, 454, drawn), { count: 3, layout: "stacked" });
  assert.deepEqual(fitDockRepos(repos, 1300, drawn), { count: 3, layout: "roomy" });
  // Not measured yet: a repository that was behind +N.
  assert.deepEqual(fitDockRepos(repos, 1300, { ...drawn, texts: [150] }), { count: 3, layout: "stacked" });
});

test("Full diff getting wider on one line is counted before switching", () => {
  assert.equal(fitDockRepos(repos, 479, { ...drawn, fullStacked: true }).layout, "stacked");
  assert.equal(fitDockRepos(repos, 480, { ...drawn, fullStacked: true }).layout, "line");
});

test("counts moving by a digit don't flip the bar back and forth", () => {
  const wider = { ...drawn, texts: [158, 130, 100] };
  assert.equal(fitDockRepos(repos, 460, drawn).layout, "line");
  assert.equal(fitDockRepos(repos, 460, wider).layout, "stacked");
  assert.equal(fitDockRepos(repos, 460, { ...drawn, wasStacked: true }).layout, "stacked");
  assert.equal(fitDockRepos(repos, 479, { ...drawn, wasStacked: true }).layout, "line");
});

test("a repo filter survives its key changing when the reply is saved", () => {
  assert.equal(resolveRepoScope(repos, { key: "live-key", label: "docs" })?.label, "docs");
  assert.equal(resolveRepoScope(repos, { key: "gone", label: "gone" }), null);
  assert.equal(resolveRepoScope(repos, null), null);
});
