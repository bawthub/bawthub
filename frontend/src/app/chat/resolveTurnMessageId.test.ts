import assert from "node:assert/strict";
import test from "node:test";

import { resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";
import { useChatStore } from "./useChatStore";

test("caches a turn-start trigger before any text or tool event arrives", () => {
  const botId = "turn-start-map-test";
  const turnId = "turn-files-only";
  const userMessageId = "user-message-uuid";

  useChatStore.getState().clearMessages(botId);

  const resolved = resolveAndCacheTurnMessageId(botId, turnId, userMessageId);

  assert.equal(resolved.umId, userMessageId);
  assert.equal(
    useChatStore.getState().getBotState(botId).turnToMessageId[turnId],
    userMessageId,
  );
});
