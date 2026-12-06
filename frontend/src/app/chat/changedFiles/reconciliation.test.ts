import assert from "node:assert/strict";
import test from "node:test";
import { actionableSummary, collapseSnapshots, verifiedCommitLabel, withAuthoritativeEvidence } from "./reconciliation";
import type { ChangedFileEntry, ChangedFilesSummary } from "./types";

const file = (turn: string, repo: string, state?: ChangedFileEntry["commit_state"]): ChangedFileEntry => ({
  turn_id: turn, repo_key: repo, path: "file.ts", change_kind: "modified",
  binary: false, truncated: false, has_content: true, commit_state: state,
  ...(state === "committed" ? { commit_evidence: { repo_id: repo, commit_hash: `${repo}1234567` } } : {}),
});
const summary = (files: ChangedFileEntry[]): ChangedFilesSummary => ({ turn_id: files.at(-1)?.turn_id ?? "", files, total_files: files.length, total_additions: 0, total_deletions: 0 });

test("both turn groups use repository/file proof, not current command output", () => {
  const earlier = file("old", "frontend");
  const current = file("new", "backend");
  const aggregate = { ...summary([]), history_files: [file("old", "frontend", "committed"), file("new", "backend", "committed")] };
  for (const raw of [earlier, current]) {
    const reconciled = withAuthoritativeEvidence(summary([raw]), aggregate);
    assert.equal(actionableSummary(reconciled).total_files, 0);
    assert.equal(verifiedCommitLabel(reconciled), `${raw.repo_key}1234567`);
  }
});

test("partial commit excludes only covered files; later snapshots remain actionable", () => {
  const mixed = summary([file("old", "frontend", "committed"), file("new", "frontend", "pending")]);
  assert.equal(verifiedCommitLabel(mixed), null);
  assert.deepEqual(actionableSummary(mixed).files.map((f) => f.turn_id), ["new"]);
});

test("request and unavailable verification never create success", () => {
  const unknown = { ...file("new", "backend", "unknown"), commit_requested: true };
  assert.equal(verifiedCommitLabel(summary([unknown])), null);
  assert.equal(actionableSummary(summary([unknown])).total_files, 1);
});

test("historical diff identity survives reconciliation", () => {
  const original = file("old", "frontend");
  const next = withAuthoritativeEvidence(summary([original]), { ...summary([]), history_files: [file("old", "frontend", "committed")] });
  assert.equal(next.files[0].turn_id, original.turn_id);
  assert.equal(next.files[0].path, original.path);
  assert.equal(next.files[0].has_content, true);
});

test("several turns editing one file collapse to one row with net +/- and the snapshot chain", () => {
  const at = (turn: string, ts: string, add: number, del: number): ChangedFileEntry => ({
    ...file(turn, "r"), created_at: ts, additions: add, deletions: del,
  });
  const rows = collapseSnapshots([at("t1", "2026-01-01T00:00:01Z", 3, 1), at("t2", "2026-01-01T00:00:02Z", 2, 2),
    at("t3", "2026-01-01T00:00:03Z", 1, 0), { ...file("t2", "r"), path: "other.ts" }]);
  assert.equal(rows.length, 2);
  const merged = rows.find((row) => row.path === "file.ts")!;
  assert.equal(merged.turn_id, "t3");
  assert.deepEqual([merged.additions, merged.deletions], [6, 3]);
  assert.deepEqual(merged.snapshots?.map((s) => s.turn_id), ["t1", "t2", "t3"]);
  assert.equal(rows.find((row) => row.path === "other.ts")!.snapshots, undefined);
});
