import assert from "node:assert/strict";
import test from "node:test";
import { create } from "zustand";
import { installLiveChangedFilesSlice } from "./installLiveChangedFilesSlice";
import type { ChangedFilesSummary } from "./types";

const summary: ChangedFilesSummary = {
  turn_id: "turn-1",
  files: [{
    turn_id: "turn-1",
    repo_key: "workspace",
    repo_label: "bawthub",
    path: "frontend/src/app/chat/ChangedFilesDock.tsx",
    change_kind: "modified",
    additions: 2,
    deletions: 1,
    binary: false,
    truncated: false,
    has_content: true,
  }],
  total_files: 1,
  total_additions: 2,
  total_deletions: 1,
};

test("upgrades an existing HMR-pinned store with live changed-file actions", () => {
  const store = create<{ bots: Record<string, unknown> }>(() => ({ bots: {} }));
  installLiveChangedFilesSlice(store);

  const upgraded = store.getState() as ReturnType<typeof store.getState> & {
    liveChangedFilesByBot: Record<string, Record<string, { summary: ChangedFilesSummary }>>;
    setLiveChangedFiles: (botId: string, turnId: string, value: ChangedFilesSummary, at: number) => void;
    clearLiveChangedFiles: (botId: string, turnId?: string) => void;
  };
  upgraded.setLiveChangedFiles("snark", "turn-1", summary, 1);
  assert.equal(
    (store.getState() as typeof upgraded).liveChangedFilesByBot.snark["turn-1"].summary,
    summary,
  );
  (store.getState() as typeof upgraded).clearLiveChangedFiles("snark", "turn-1");
  assert.deepEqual((store.getState() as typeof upgraded).liveChangedFilesByBot, {});
});

test("does not replace actions on an already-current store", () => {
  const setLiveChangedFiles = () => {};
  const clearLiveChangedFiles = () => {};
  const store = create(() => ({
    liveChangedFilesByBot: {},
    setLiveChangedFiles,
    clearLiveChangedFiles,
  }));
  installLiveChangedFilesSlice(store);
  assert.equal(store.getState().setLiveChangedFiles, setLiveChangedFiles);
  assert.equal(store.getState().clearLiveChangedFiles, clearLiveChangedFiles);
});
