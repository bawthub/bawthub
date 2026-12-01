import assert from "node:assert/strict";
import test from "node:test";

import {
  recoverTurnMetadataFromRecords,
} from "./recoverTurnUsage";

const usage = {
  input_tokens: 1885,
  cache_read_tokens: 137728,
  cache_creation_tokens: 0,
  output_tokens: 14479,
  context_window: 372000,
};

test("recovers usage and completion time for the exact turn", () => {
  const recovered = recoverTurnMetadataFromRecords(
    [
      { id: "turn-other", token_usage: usage, ended_at: "2026-08-01T08:53:44Z" },
      {
        id: "turn-target",
        model: "gpt-5.6-sol@openai-oauth",
        token_usage: usage,
        ended_at: "2026-08-01T09:03:35.550689-04:00",
      },
    ],
    "turn-target",
  );

  assert.equal(recovered?.model, "gpt-5.6-sol@openai-oauth");
  assert.equal(recovered?.tokenUsage?.cache_read_tokens, 137728);
  assert.equal(recovered?.completedAt, "2026-08-01T09:03:35.550689-04:00");
});

test("does not borrow usage from a different turn", () => {
  assert.equal(
    recoverTurnMetadataFromRecords(
      [{ id: "turn-other", token_usage: usage, ended_at: "2026-08-01T09:03:35Z" }],
      "turn-target",
    ),
    null,
  );
});

test("recovers by trigger message when the turn-start mapping was missed", () => {
  const recovered = recoverTurnMetadataFromRecords(
    [{
      id: "turn-target",
      trigger_message_id: "user-123",
      token_usage: usage,
      ended_at: "2026-08-01T09:03:35Z",
    }],
    null,
    "user-123",
  );
  assert.equal(recovered?.tokenUsage?.cache_read_tokens, usage.cache_read_tokens);
});

test("recovers changed files even when usage already arrived on another channel", () => {
  const changedFiles = {
    turn_id: "turn-target",
    files: [{
      turn_id: "turn-target",
      repo_key: "workspace",
      repo_label: "bawthub",
      path: "frontend/src/app/chat/ChangedFilesDock.tsx",
      change_kind: "modified" as const,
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
  const recovered = recoverTurnMetadataFromRecords(
    [{ id: "turn-target", changed_files: changedFiles }],
    "turn-target",
  );
  assert.equal(recovered?.tokenUsage, undefined);
  assert.equal(recovered?.changedFiles, changedFiles);
});
