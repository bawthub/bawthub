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
