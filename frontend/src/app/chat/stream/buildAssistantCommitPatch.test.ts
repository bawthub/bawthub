import assert from "node:assert/strict";
import test from "node:test";

import { buildAssistantCommitPatch } from "./buildAssistantCommitPatch";

// ---------------------------------------------------------------------------
// Turn-end alteration regression (sibling to the clientKey React-key fix in
// useChatStore.dedupe.test.ts).
//
// InFlightBubble and the committed MessageItem both delegate assistant content
// to AssistantTurn + RichMarkdown. InFlightBubble throttles the content prop,
// while the committed path supplies the final stored text.
//
// At terminal stream status, useChatStreamSync upserts the assistant content
// as a handoff from InFlightBubble — which already painted that exact text.
// Without animate=false on the upsert, MessageItem mounts with
// `animate-slide-in-left` and visibly re-fires the slide-in animation over the
// same canonical Markdown output.
//
// history/normalize.ts and history/turnLogMessages.ts already set
// animate:false on every server-loaded message — this test locks in the
// matching contract for the live stream-sync commit path.
// ---------------------------------------------------------------------------

test("turn-end alteration: terminal stream commit patch sets animate=false (no slide-in re-fire)", () => {
  const patch = buildAssistantCommitPatch({
    id: "local-assistant-1",
    content: "final answer",
    timestamp: "2026-06-14T12:00:00.001Z",
  });
  // shouldAnimate evaluation from MessageList.tsx:69 — MUST be false so the
  // bubble does NOT re-fire animate-slide-in-left on the handoff from
  // InFlightBubble.
  const shouldAnimate = patch.animate !== false;
  assert.equal(
    shouldAnimate,
    false,
    "stream-sync's terminal-status upsert must set animate=false; otherwise MessageItem re-fires animate-slide-in-left and the bubble visibly slides in over the same content InFlightBubble was already showing",
  );
});

test("turn-end alteration: terminal stream commit patch carries ordering and completion times separately", () => {
  const patch = buildAssistantCommitPatch({
    id: "local-assistant-2",
    content: "  whitespace preserved  ",
    timestamp: "2026-06-14T12:00:00.500Z",
    completedAt: "2026-06-14T12:07:00.000Z",
  });
  assert.equal(patch.id, "local-assistant-2");
  assert.equal(patch.role, "assistant");
  assert.equal(patch.content, "  whitespace preserved  ");
  assert.equal(patch.timestamp, "2026-06-14T12:00:00.500Z");
  assert.equal(patch.completedAt, "2026-06-14T12:07:00.000Z");
});

test("turn-end handoff preserves streamed reasoning on the committed message", () => {
  const reasoningSegments = [
    { offset: 0, text: "First thought." },
    { offset: 12, text: "Second thought." },
  ];
  const patch = buildAssistantCommitPatch({
    id: "assistant-3",
    content: "final answer",
    timestamp: "2026-07-15T12:00:00.000Z",
    reasoning: "First thought.\n\nSecond thought.",
    reasoningSegments,
  });

  assert.equal(patch.reasoning, "First thought.\n\nSecond thought.");
  assert.deepEqual(patch.reasoningSegments, reasoningSegments);
});

test("turn-end handoff omits empty reasoning so it cannot clobber an existing lane", () => {
  const patch = buildAssistantCommitPatch({
    id: "assistant-4",
    content: "final answer",
    timestamp: "2026-07-15T12:00:00.000Z",
    reasoning: "",
  });

  assert.equal("reasoning" in patch, false);
});

// TASK-661: when turn_complete beats this terminal commit, the changed-file
// summary is carried forward onto the committed message so file links render
// live instead of only after a reload.
test("turn-end handoff carries the changed-file summary when present", () => {
  const changedFiles = {
    turn_id: "turn-1",
    files: [
      {
        turn_id: "turn-1", repo_key: "r", path: "a.py", change_kind: "modified",
        additions: 2, deletions: 1, binary: false, truncated: false, has_content: true,
      },
    ],
    total_files: 1,
    total_additions: 2,
    total_deletions: 1,
  };
  const patch = buildAssistantCommitPatch({
    id: "assistant-5",
    content: "done",
    timestamp: "2026-07-27T12:00:00.000Z",
    changedFiles,
  });
  assert.deepEqual(patch.changedFiles, changedFiles);
});

test("turn-end handoff omits changedFiles when absent so it can't clobber a later graft", () => {
  const patch = buildAssistantCommitPatch({
    id: "assistant-6",
    content: "done",
    timestamp: "2026-07-27T12:00:00.000Z",
  });
  assert.equal("changedFiles" in patch, false);
});

test("live /new omits the empty SSE summary, matching history hydration", () => {
  const patch = buildAssistantCommitPatch({
    id: "reset-reply",
    content: "Session reset. Continuity restored.",
    timestamp: "2026-09-28T23:43:53.000Z",
    changedFiles: {
      turn_id: "reset-turn", files: [], total_files: 0,
      total_additions: 0, total_deletions: 0,
    },
  });
  assert.equal("changedFiles" in patch, false);
});

test("empty completion cannot overwrite a changed-files summary already grafted onto the answer", () => {
  const existing = {
    turn_id: "turn-1",
    files: [{
      turn_id: "turn-1", repo_key: "repo", path: "a.ts", change_kind: "modified",
      binary: false, truncated: false, has_content: true,
    }],
    total_files: 1, total_additions: 1, total_deletions: 0,
  };
  const patch = buildAssistantCommitPatch({
    id: "reply", content: "Done", timestamp: "2026-09-28T23:43:53.000Z",
    changedFiles: { ...existing, files: [], total_files: 0 },
  });
  assert.equal({ changedFiles: existing, ...patch }.changedFiles, existing);
});

test("turn-end handoff carries screenshot attachments when completion arrives first", () => {
  const attachments = [{
    assetId: "ma_test",
    kind: "image" as const,
    mimeType: "image/webp",
    width: 1280,
    height: 720,
    urls: {
      thumb: "/api/chat/uploads/ma_test/thumb",
      preview: "/api/chat/uploads/ma_test/preview",
      original: "/api/chat/uploads/ma_test",
    },
  }];
  const patch = buildAssistantCommitPatch({
    id: "assistant-7",
    content: "done",
    timestamp: "2026-07-31T12:00:00.000Z",
    attachments,
  });
  assert.deepEqual(patch.attachments, attachments);
});

test("turn-end handoff omits empty attachments so it cannot clobber a later graft", () => {
  const patch = buildAssistantCommitPatch({
    id: "assistant-8",
    content: "done",
    timestamp: "2026-07-31T12:00:00.000Z",
    attachments: [],
  });
  assert.equal("attachments" in patch, false);
});
