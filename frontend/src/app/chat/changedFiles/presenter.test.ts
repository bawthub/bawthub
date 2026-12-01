import assert from "node:assert/strict";
import test from "node:test";
import type {
  ChangedFilesSummary,
  ConversationChangedFilesSummary,
} from "./types";
import {
  resolveChangedFilesPresenterTurnId,
  selectVisibleChangedFilesTurnId,
} from "./presenter";

function summary(turnId: string, commitRequested = false): ChangedFilesSummary {
  return {
    turn_id: turnId,
    files: [{
      turn_id: turnId, repo_key: "repo", path: "a.ts", change_kind: "modified",
      binary: false, truncated: false, has_content: true,
    }],
    total_files: 1,
    total_additions: 0,
    total_deletions: 0,
    ...(commitRequested ? { commit_requested: true } : {}),
  };
}

const aggregate: ConversationChangedFilesSummary = {
  ...summary("turn-2"),
  turn_ids: ["turn-1", "turn-2"],
};

test("selects the latest visible uncommitted changed-files turn", () => {
  assert.equal(
    selectVisibleChangedFilesTurnId([summary("turn-1"), summary("turn-2")]),
    "turn-2",
  );
});

test("requesting a commit does not remove its presenter", () => {
  assert.equal(selectVisibleChangedFilesTurnId([summary("turn-3", true)]), "turn-3");
});

test("empty live /new summaries cannot take ownership from a rendered file card", () => {
  const reset = { ...summary("reset"), files: [], total_files: 0 };
  const visible = selectVisibleChangedFilesTurnId([summary("turn-1"), summary("turn-2"), reset]);
  assert.equal(visible, "turn-2");
  // An invalid reset anchor previously fetched an empty aggregate and permanently
  // demoted turn-2 to ChangedFilesRow (no Other files or commit controls).
  assert.equal(resolveChangedFilesPresenterTurnId(visible, aggregate), "turn-2");
});

test("no-file replies, missing metadata, and repeated resets leave the owner unchanged", () => {
  const empty = { ...summary("empty"), files: [], total_files: 0 };
  assert.equal(selectVisibleChangedFilesTurnId([null, empty, undefined]), null);
  assert.equal(selectVisibleChangedFilesTurnId([summary("turn-2"), empty, undefined, empty]), "turn-2");
  assert.equal(selectVisibleChangedFilesTurnId([summary("turn-2"), empty, summary("turn-3")]), "turn-3");
});

test("only renderable summaries can own the card; committed and ignored snapshots still qualify", () => {
  const ignored = { ...summary("ignored"), total_files: 0 };
  ignored.files[0].ignored = true;
  const missingFiles = { ...summary("missing-files"), files: [] };
  const saved = summary("saved", true);
  saved.files[0] = { ...saved.files[0], ignored: true, commit_state: "committed" };
  assert.equal(selectVisibleChangedFilesTurnId([saved, ignored, missingFiles]), "ignored");
});

test("retains the aggregate presenter while /new clears visible metadata", () => {
  assert.equal(resolveChangedFilesPresenterTurnId(null, aggregate), "turn-2");
});

test("prefers a visible turn when the aggregate contains it", () => {
  assert.equal(resolveChangedFilesPresenterTurnId("turn-1", aggregate), "turn-1");
});
