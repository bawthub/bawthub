import assert from "node:assert/strict";
import test from "node:test";

import type { Message } from "../useChatStore";
import { recoverDroppedAgentReply } from "./recoverDroppedAgentReply";

const assistantMessage: Message = {
  id: "assistant-1",
  role: "assistant",
  content: "persisted response",
  timestamp: "2026-07-16T17:00:00.000Z",
};
const assistantMessageId = "assistant-1";

test("refreshes history before deciding a dropped agent reply is missing", async () => {
  let messages: Message[] = [];
  const recovered = await recoverDroppedAgentReply({
    assistantMessageId,
    loadRecentHistory: async () => {
      messages = [assistantMessage];
    },
    getMessages: () => messages,
  });

  assert.equal(recovered, true);
});

test("does not accept a different assistant row as the dropped turn's reply", async () => {
  const recovered = await recoverDroppedAgentReply({
    assistantMessageId: "assistant-missing",
    loadRecentHistory: async () => undefined,
    getMessages: () => [assistantMessage],
  });

  assert.equal(recovered, false);
});

test("treats a failed history refresh as unrecovered", async () => {
  const recovered = await recoverDroppedAgentReply({
    assistantMessageId,
    loadRecentHistory: async () => {
      throw new Error("history unavailable");
    },
    getMessages: () => [assistantMessage],
  });

  assert.equal(recovered, false);
});
