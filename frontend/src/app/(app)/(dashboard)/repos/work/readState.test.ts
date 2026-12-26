import assert from "node:assert/strict";
import test from "node:test";
import type { WorkRepo } from "@/lib/repoWork";
import type { WorkTreeFrame } from "@/lib/repoWorkspace";
import { emptyText, readState, repoSummary } from "./readState";
import type { RepoWork } from "./repoWorkState";

const NOW = Date.UTC(2026, 0, 1, 12);
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const repo = (id: string, more: Partial<WorkRepo> = {}): WorkRepo => ({
  id, name: id, path: id, createdAt: "", branch: "main", copies: 1, scratchFiles: 0, unreadable: 0, error: null, savedAt: null, ...more,
});
const copy = (parentId: string, more: Partial<WorkTreeFrame>): WorkTreeFrame => ({
  repo: { id: `${parentId}-al`, name: `${parentId} · al`, path: "" }, kind: "worktree", parentId, owner: null, branch: "x", upstream: null,
  ahead: 0, behind: 0, stale: false, files: [], attributions: [], turns: [], ...more,
});
const work = (repos: WorkRepo[], more: Partial<RepoWork> = {}): RepoWork => ({
  generatedAt: ago(5), updating: false, ready: true, warnings: [], repos, rows: [], trees: [], tasks: {}, ...more,
});
/** Header, empty state and the repository's line in the list, as one reader sees them. */
const said = (data: RepoWork, repoId: string | null, stream: "live" | "lost" = "live", refreshFailed = false) => {
  const state = readState(data, repoId, stream, refreshFailed, NOW);
  const scope = data.repos.find((item) => item.id === repoId) ?? null;
  return [state.label, emptyText(state, scope), repoSummary(data, scope, [], state.kind)];
};

test("only a complete, current read calls a repository clean, by name", () => {
  assert.deepEqual(said(work([repo("app")]), "app"), ["Live", "No open changes in app (main).", "No open changes"]);
});

test("a copy that was not read makes every part of the page say partial", () => {
  const partial = ["Partial · 1 copy not checked", "No changes found in what was checked.", "No changes found · 1 copy not checked"];
  assert.deepEqual(said(work([repo("app", { unreadable: 1 })]), "app"), partial);
  assert.deepEqual(said(work([repo("app")], { trees: [copy("app", { stale: true })] }), "app"), partial, "a failed read counts like an unseen folder");
});

test("a gap elsewhere does not mark the repository in view", () => {
  const data = work([repo("app"), repo("docs", { unreadable: 2 })]);
  assert.equal(readState(data, "app", "live", false, NOW).kind, "live");
  assert.equal(readState(data, null, "live", false, NOW).label, "Partial · 2 copies not checked");
});

test("a failed refresh shows when the saved changes are from, never Live", () => {
  const data = work([repo("app", { unreadable: 1 })]);
  assert.deepEqual(said(data, "app", "live", true), ["Last saved 5m ago", "No changes found in what was checked.", "No changes found · 1 copy not checked"]);
  assert.deepEqual(readState(data, "app", "live", true, NOW).problems, ["Couldn’t refresh. Showing the changes saved 5m ago."]);
  assert.equal(said(work([repo("app")]), "app", "lost")[0], "Reconnecting · last saved 5m ago");
});

test("a repository that could not be read is dated by its own last good read", () => {
  const data = work([repo("app", { error: "gone", savedAt: ago(90) }), repo("docs")]);
  assert.deepEqual(said(data, "app"), ["Last saved 1h ago", "No open changes at the last check.", "No changes found · Last check failed"]);
  assert.equal(readState(data, null, "live", false, NOW).label, "Partial · app not checked");
});

test("a repository that was never read claims no earlier check", () => {
  const data = work([repo("app", { error: "folder not found" })]);
  assert.deepEqual(said(data, "app"), ["Last check failed", "No saved changes to show.", "Nothing saved · Last check failed"]);
  assert.deepEqual(readState(data, "app", "live", false, NOW).problems, ["app could not be fully read, and there is no earlier check to show."]);
});

test("a failed read over an incomplete one speaks only for what was checked", () => {
  const data = work([repo("app", { error: "gone", savedAt: ago(90), unreadable: 1 })]);
  assert.deepEqual(said(data, "app"), ["Last saved 1h ago", "No changes found in what was checked.", "No changes found · Last check failed"]);
});
