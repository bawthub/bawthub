import assert from "node:assert/strict";
import test from "node:test";

import { handleFileChanged } from "./useUnifiedEventStream";
import { applyTurnCompleteMetadata } from "./turns/graftTurnCompleteMetadata";
import { useChatStore } from "./useChatStore";
import type { FileChangedEvent, TurnCompleteEvent } from "./unifiedEventTypes";

const botId = "file-changed-map-test";
const turnId = "turn-files-only";
const userMessageId = "user-message-uuid";

const summary = {
  turn_id: turnId,
  files: [{
    turn_id: turnId,
    repo_key: "workspace",
    repo_label: "bawthub",
    path: "frontend/src/app/chat/ChangedFilesRow.tsx",
    change_kind: "modified",
    additions: 1,
    deletions: 0,
    binary: false,
    truncated: false,
    has_content: true,
    content_type: "text/plain; charset=utf-8",
  }],
  total_files: 1,
  total_additions: 1,
  total_deletions: 0,
};

test("file_changed alone maps the turn so lean completion grafts the inline summary", () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, liveChangedFilesByBot: {} });
  const store = useChatStore.getState();
  store.setMessages(botId, [
    { id: userMessageId, role: "user", content: "change it", timestamp: 100 },
    { id: "assistant-message-uuid", role: "assistant", content: "done", timestamp: 101 },
  ]);

  handleFileChanged({
    _type: "file_changed",
    turn_id: turnId,
    trigger_message_id: userMessageId,
    bot_id: botId,
    user_id: "operator",
    file: summary.files[0],
    summary,
    ts: 200,
  } satisfies FileChangedEvent);

  assert.equal(
    useChatStore.getState().getBotState(botId).turnToMessageId[turnId],
    userMessageId,
  );

  // Model the production failure: completion itself omits changed_files even
  // though the live drawer already holds the canonical durable summary.
  const grafted = applyTurnCompleteMetadata({
    _type: "turn_complete",
    turn_id: turnId,
    bot_id: botId,
    user_id: "operator",
    status: "completed",
    ts: 201,
  } satisfies TurnCompleteEvent);

  assert.equal(grafted, true);
  assert.deepEqual(
    useChatStore.getState().turnCompletions[`${botId}:${turnId}`]?.changedFiles,
    summary,
    "completion ledger must carry the existing drawer summary into a later stream commit",
  );
  assert.deepEqual(
    useChatStore.getState().getBotState(botId).messages
      .find((message) => message.id === "assistant-message-uuid")?.changedFiles,
    summary,
  );
});

test("lean completion preserves the live drawer summary before assistant commit", () => {
  const raceBotId = `${botId}-race`;
  useChatStore.setState({ bots: {}, turnCompletions: {}, liveChangedFilesByBot: {} });
  const store = useChatStore.getState();
  store.setMessages(raceBotId, [
    { id: userMessageId, role: "user", content: "change it", timestamp: 100 },
  ]);

  handleFileChanged({
    _type: "file_changed",
    turn_id: turnId,
    trigger_message_id: userMessageId,
    bot_id: raceBotId,
    user_id: "operator",
    file: summary.files[0],
    summary,
    ts: 200,
  } satisfies FileChangedEvent);

  const grafted = applyTurnCompleteMetadata({
    _type: "turn_complete",
    turn_id: turnId,
    bot_id: raceBotId,
    user_id: "operator",
    status: "completed",
    ts: 201,
  } satisfies TurnCompleteEvent);

  assert.equal(grafted, false, "assistant row has not committed yet");
  assert.deepEqual(
    useChatStore.getState().turnCompletions[`${raceBotId}:${turnId}`]?.changedFiles,
    summary,
    "terminal stream commit must still be able to carry the drawer summary forward",
  );
  assert.ok(
    useChatStore.getState().liveChangedFilesByBot[raceBotId]?.[turnId],
    "drawer stays visible until the later assistant commit consumes the ledger",
  );

  store.upsertMessage(raceBotId, {
    id: "assistant-race-uuid",
    role: "assistant",
    content: "done",
    timestamp: 101,
  });

  assert.deepEqual(
    useChatStore.getState().getBotState(raceBotId).messages
      .find((message) => message.id === "assistant-race-uuid")?.changedFiles,
    summary,
    "completion watcher grafts the summary as soon as the assistant row commits",
  );
  assert.equal(
    useChatStore.getState().liveChangedFilesByBot[raceBotId],
    undefined,
    "drawer retires only after the inline summary exists",
  );
});
