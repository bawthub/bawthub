import assert from "node:assert/strict";
import test from "node:test";

import { estimateTerminalAssistantRowHeight } from "./terminalRowEstimate";

const changedFiles = {
  turn_id: "turn-1",
  files: [
    {
      turn_id: "turn-1",
      repo_key: "bawthub",
      path: "frontend/src/app/chat/MessageList.tsx",
      change_kind: "modified" as const,
      additions: 4,
      deletions: 2,
      binary: false,
      truncated: false,
      has_content: true,
    },
  ],
  total_files: 1,
  total_additions: 4,
  total_deletions: 2,
};

test("terminal changed-files row preserves the measured live body height", () => {
  const estimate = estimateTerminalAssistantRowHeight({
    heuristicHeight: 180,
    streamedHeight: 620,
    changedFiles,
  });

  assert.equal(estimate, 716);
  assert.ok(
    estimate >= 620,
    "turn completion must not collapse below the already-rendered live body height",
  );
});

test("terminal changed-files estimate includes repository group headers", () => {
  const estimate = estimateTerminalAssistantRowHeight({
    heuristicHeight: 100,
    streamedHeight: 900,
    changedFiles: {
      ...changedFiles,
      files: [
        changedFiles.files[0],
        { ...changedFiles.files[0], path: "frontend/src/app/chat/Composer.tsx" },
        { ...changedFiles.files[0], path: "frontend/src/app/repos/page.tsx" },
        {
          ...changedFiles.files[0],
          repo_key: "llm-bawt",
          path: "README.md",
        },
      ],
      total_files: 4,
    },
  });

  assert.equal(estimate, 1108);
  assert.ok(estimate >= 900);
});

test("terminal row without changed files retains the larger content estimate", () => {
  assert.equal(
    estimateTerminalAssistantRowHeight({
      heuristicHeight: 420,
      streamedHeight: 360,
    }),
    420,
  );
});
