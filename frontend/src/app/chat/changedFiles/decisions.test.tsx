import assert from "node:assert/strict";
import test from "node:test";
import { decisionTargets } from "./decisions";
import { actionableSummary, withAuthoritativeEvidence } from "./reconciliation";
import { buildScopedCommitScope } from "./commitPrompt";
import { setChangedFilesIgnored } from "./api";
import type { ChangedFileEntry, ConversationChangedFilesSummary } from "./types";

const file = (turn_id: string, path = "same.py", ignored = false): ChangedFileEntry => ({
  turn_id, path, repo_key: "repo", repo_label: "bawthub", ignored,
  snapshot_version: "a".repeat(64), binary: false, truncated: false,
  has_content: true, change_kind: "modified", commit_state: "pending", additions: 2,
});
const summary = (files: ChangedFileEntry[]): ConversationChangedFilesSummary => ({
  turn_id: "new", turn_ids: [...new Set(files.map((f) => f.turn_id))], files,
  history_files: files, total_files: files.length, total_additions: files.length * 2,
  total_deletions: 0, bot_id: "snark", user_id: "operator",
});

test("ignore selection covers earlier captures but never a later edit or another file", () => {
  const old = file("old"), now = file("now"), later = file("later"), other = file("old", "other.py");
  assert.deepEqual(decisionTargets([now], [old, other, now, later], true), [now, old]);
  assert.deepEqual(decisionTargets([now], [old, other, now, later], false), [now]);
  assert.deepEqual(decisionTargets([now], [old, other, later], true), [now]);
});

test("ignored snapshots disappear from counts and commit prompts, but remain in history", () => {
  const ignored = file("old", "ignored.py", true), pending = file("new", "pending.py");
  const reconciled = withAuthoritativeEvidence(summary([{ ...ignored, ignored: false }, pending]), summary([ignored, pending]));
  const actionable = actionableSummary(reconciled);
  assert.equal(actionable.total_files, 1);
  assert.equal(actionable.total_additions, 2);
  assert.deepEqual(actionable.files, [pending]);
  assert.equal(reconciled.history_files?.length, 2);
  assert.doesNotMatch(buildScopedCommitScope(reconciled), /ignored.py/);
  assert.match(buildScopedCommitScope(reconciled), /pending.py/);
});

test("decision API sends exact snapshots and surfaces failure without local dismissal", async () => {
  const original = globalThis.fetch;
  let body: Record<string, unknown> | undefined;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ detail: "Changes updated; refresh and try again" }), { status: 409 });
  };
  try {
    await assert.rejects(setChangedFilesIgnored({ botId: "snark", userId: "operator", sessionId: "s",
      files: [file("t")], ignored: true }), /Changes updated/);
    assert.deepEqual(body, { bot_id: "snark", user_id: "operator", session_id: "s", ignored: true,
      files: [{ turn_id: "t", repo_key: "repo", path: "same.py", snapshot_version: "a".repeat(64) }] });
  } finally { globalThis.fetch = original; }
});
