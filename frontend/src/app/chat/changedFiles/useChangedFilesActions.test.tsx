import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangedFileEntry, ChangedFilesSummary } from "./types";

mock.module("./useChangedFileDecisions", {
  namedExports: { useChangedFileDecisions: () => ({ available: true, busy: false, error: null, change: async () => {} }) },
});

const file = (turn: string, path: string, extra: Partial<ChangedFileEntry> = {}): ChangedFileEntry => ({
  turn_id: turn, repo_key: "sample", path, change_kind: "modified", additions: 1, deletions: 0,
  binary: false, truncated: false, has_content: true, commit_state: "pending", ...extra,
});
const summary = (turn: string, files: ChangedFileEntry[]): ChangedFilesSummary => ({
  turn_id: turn, turn_ids: [turn], files, history_files: files, total_files: files.length, total_additions: 0, total_deletions: 0,
});

const early = [file("old", "early.ts"), file("old", "done.ts", { commit_state: "committed" })];
const latest = [file("new", "a.ts"), file("new", "b.ts"), file("new", "skip.ts", { ignored: true })];

async function actions({ live = false, replying = false, pending = [early[0], latest[0], latest[1]] } = {}) {
  const { useChangedFilesActions } = await import("./useChangedFilesActions");
  let result: ReturnType<typeof useChangedFilesActions>;
  const dock = {
    summary: null, live, latestTurn: summary("new", latest),
    conversation: {
      summary: { ...summary("new", pending), history_files: [...early, ...latest] },
      otherSummary: summary("old", early), resolvedSessionId: "s",
    },
  } as unknown as Parameters<typeof useChangedFilesActions>[0]["dock"];
  function Probe() {
    result = useChangedFilesActions({ dock, sessionId: null, onCommit: async () => {}, replying, onCommitted: () => {} });
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return result!;
}

test("scopes name the latest reply and earlier changes, leaving out ignored and committed files", async () => {
  const result = await actions();
  assert.equal(result.commitAll?.label, "Commit all");
  assert.equal(result.commitTurn?.detail, "Latest reply · 2 files");
  assert.deepEqual(result.ignoreScopes.map(({ scope, files }) => [scope, files.map(({ path }) => path)]), [
    ["Latest reply", ["a.ts", "b.ts"]], ["Earlier changes", ["early.ts"]],
  ]);
  assert.deepEqual(result.ignored.map(({ path }) => path), ["skip.ts"]);
});

test("nothing is committed while a reply runs, and live files are read-only", async () => {
  const replying = await actions({ replying: true });
  assert.equal(replying.commitAll, null);
  assert.equal(replying.commitTurn, null);
  assert.equal(replying.canIgnore, true);
  const live = await actions({ live: true });
  assert.equal(live.commitAll, null);
  assert.deepEqual([live.canIgnore, live.ignoreScopes.length, live.ignored.length], [false, 0, 0]);
});

test("ignoring the last file leaves Restore without a commit; scratch-only changes are dismissed", async () => {
  const empty = await actions({ pending: [] });
  assert.equal(empty.commitAll, null);
  assert.equal(empty.ignored.length, 1);
  const scratch = await actions({ pending: [file("new", "tmp.py", { in_repo: false })] });
  assert.equal(scratch.commitAll?.label, "Dismiss all");
});
