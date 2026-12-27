import assert from "node:assert/strict";
import test from "node:test";

import type { TurnLogRecord } from "../turnLogs";
import type { Message } from "../useChatStore";
import { fetchTurnLogsOnceReachable, recoverDroppedAgentReply } from "./recoverDroppedAgentReply";

const assistantMessage: Message = {
  id: "assistant-1",
  role: "assistant",
  content: "persisted response",
  timestamp: "2026-07-16T17:00:00.000Z",
};
const dropped = { userMessageId: "user-1", assistantMessageId: "assistant-1", error: "Load failed", content: "" };
const turn = (status: string) => ({
  id: "turn-1", status, ended_at: "2026-07-16T17:00:00.000Z", trigger_message_id: "user-1",
}) as TurnLogRecord;

test("refreshes history before deciding a dropped agent reply is missing", async () => {
  let messages: Message[] = [];
  const recovered = await recoverDroppedAgentReply({
    dropped,
    turns: [],
    loadRecentHistory: async () => {
      messages = [assistantMessage];
    },
    getMessages: () => messages,
  });

  assert.equal(recovered, true);
});

test("does not accept a different assistant row as the dropped turn's reply", async () => {
  const recovered = await recoverDroppedAgentReply({
    dropped: { ...dropped, assistantMessageId: "assistant-missing" },
    turns: [],
    loadRecentHistory: async () => undefined,
    getMessages: () => [assistantMessage],
  });

  assert.equal(recovered, false);
});

test("treats a failed history refresh as unrecovered", async () => {
  const recovered = await recoverDroppedAgentReply({
    dropped,
    turns: [],
    loadRecentHistory: async () => {
      throw new Error("history unavailable");
    },
    getMessages: () => [assistantMessage],
  });

  assert.equal(recovered, false);
});

for (const [name, status, streamed, expected] of [
  ["a failed turn that saved nothing past the streamed part is not recovered", "error", "persisted response", false],
  ["a failed turn whose saved reply says more is recovered", "error", "persisted", true],
  ["a finished turn whose whole reply had streamed is recovered", "ok", "persisted response", true],
] as const) {
  test(name, async () => {
    assert.equal(await recoverDroppedAgentReply({
      dropped: { ...dropped, content: streamed },
      turns: [turn(status)],
      loadRecentHistory: async () => undefined,
      getMessages: () => [assistantMessage],
    }), expected);
  });
}

test("a turn-log read that fails as the server comes back is asked once more", async () => {
  const realFetch = globalThis.fetch;
  let reads = 0;
  let failures = 1;
  globalThis.fetch = (async () => {
    reads++;
    if (failures-- > 0) throw new TypeError("Load failed");
    return Response.json({ turns: [turn("ok")] });
  }) as typeof fetch;
  try {
    assert.equal((await fetchTurnLogsOnceReachable(new URLSearchParams()))?.length, 1);
    assert.equal(reads, 2);
    reads = 0;
    failures = 9;
    assert.equal(await fetchTurnLogsOnceReachable(new URLSearchParams()), null);
    assert.equal(reads, 2, "it doesn't keep asking");
  } finally {
    globalThis.fetch = realFetch;
  }
});
