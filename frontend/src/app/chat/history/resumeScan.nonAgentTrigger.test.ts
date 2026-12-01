import assert from "node:assert/strict";
import test from "node:test";

import { runResumeScan } from "./resumeScan";
import { useChatStore } from "../useChatStore";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const bot = "nonagent-resume-bot";
const turn = "turn-nonagent-pending";

function reply(data: unknown): Response {
  return { ok: true, json: async () => data } as Response;
}

async function scanWith(turnRow: Record<string, unknown>) {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  const prior = { id: "prior-user", role: "user" as const, content: "old prompt", timestamp: 1 };
  useChatStore.getState().setMessages(bot, [prior]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) =>
    String(url).startsWith("/api/chat/turn-logs/")
      ? reply({ status: "streaming", ended_at: null, response: "" })
      : reply({ turns: [{ id: turn, status: "streaming", ended_at: null,
          created_at: "2026-09-27T23:00:00Z", ...turnRow }] })
  ) as typeof fetch;
  try {
    return await runResumeScan({
      selectedBot: bot, selectedUser: "operator", isAgent: false, mappedMessages: [prior],
      getPendingTurns: () => new Map(), bumpPendingTurns: () => {},
      resumeController: { setResumeTurnId: () => {} } as unknown as Parameters<typeof runResumeScan>[0]["resumeController"],
      setIsLoading: () => {}, setIsStreaming: () => {},
      setLastAnimation: () => {}, unlockAndFollow: () => {},
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("non-agent resume with an unloaded trigger id pairs with a stand-in, not the prior prompt", async () => {
  const scan = await scanWith({ trigger_message_id: "missing-trigger", user_prompt: "new prompt" });
  assert.equal(scan.resumeUserMsgId, "missing-trigger");
  const msgs = useChatStore.getState().getBotState(bot).messages;
  const standIn = msgs.find((m) => m.id === "missing-trigger");
  assert.equal(standIn?.role, "user");
  assert.equal(standIn?.content, "new prompt");
});

test("non-agent resume without a trigger id falls back to the latest user message", async () => {
  const scan = await scanWith({ user_prompt: "new prompt" });
  assert.equal(scan.resumeUserMsgId, "prior-user");
});
