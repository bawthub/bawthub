import assert from "node:assert/strict";
import test from "node:test";

import { applyLiveChangedFilesSnapshot } from "./useLiveChangedFilesHydration";
import { useChatStore } from "../useChatStore";
import type { ChangedFilesSummary } from "./types";

function summary(path: string): ChangedFilesSummary {
  return {
    turn_id: "turn-1",
    files: [{
      turn_id: "turn-1", repo_key: "workspace", repo_label: "bawthub", path,
      change_kind: "modified", additions: 1, deletions: 0, binary: false,
      truncated: false, has_content: true,
    }],
    total_files: 1, total_additions: 1, total_deletions: 0,
  };
}

test("hydration snapshot does not overwrite a file_changed event that arrived mid-fetch", () => {
  const startedAt = 1_000;
  // SSE event lands after the request started.
  useChatStore.getState().setLiveChangedFiles("bot-h", "turn-1", summary("newer.ts"), startedAt + 1);
  applyLiveChangedFilesSnapshot("bot-h", [{ id: "turn-1", changed_files: summary("older.ts") }], startedAt);
  const entry = useChatStore.getState().liveChangedFilesByBot["bot-h"]["turn-1"];
  assert.equal(entry.summary.files[0].path, "newer.ts");
});

test("TASK-3179: a snapshot that predates a live turn never deletes it", () => {
  const startedAt = 2_000;
  useChatStore.getState().setLiveChangedFiles("bot-d", "turn-new", summary("live.ts"), startedAt + 2);
  useChatStore.getState().setLiveChangedFiles("bot-d", "turn-gone", summary("old.ts"), startedAt - 5);
  applyLiveChangedFilesSnapshot("bot-d", [], startedAt);
  const entries = useChatStore.getState().liveChangedFilesByBot["bot-d"] ?? {};
  assert.ok(entries["turn-new"], "the turn a live event wrote after the request started survives");
  assert.equal(entries["turn-gone"], undefined, "a turn the snapshot no longer lists and no event touched is cleared");
});

test("TASK-3179: a snapshot never revives a turn whose turn_complete already arrived", () => {
  const store = useChatStore.getState();
  store.recordTurnCompletion({ turnId: "turn-done", botId: "bot-c", userId: "user", status: "completed", ts: 1 });
  try {
    applyLiveChangedFilesSnapshot("bot-c", [{ id: "turn-done", changed_files: summary("done.ts") }], 3_000);
    assert.equal(useChatStore.getState().liveChangedFilesByBot["bot-c"]?.["turn-done"], undefined);
  } finally {
    store.clearTurnCompletion("bot-c", "turn-done");
  }
});
