import assert from "node:assert/strict";
import test from "node:test";

import { runResumeScan } from "./resumeScan";
import { useChatStore } from "../useChatStore";
import { liveTurnMessages } from "../turns/liveTurns";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const bot = "nonagent-resume-bot";
const turn = "turn-nonagent-pending";

function reply(data: unknown): Response {
  return { ok: true, json: async () => data } as Response;
}

/** The user message the recovered live turn is paired with. */
const answers = () => liveTurnMessages(bot, null).get(turn);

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
      unlockAndFollow: () => {},
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("non-agent resume with an unloaded trigger id pairs with a stand-in, not the prior prompt", async () => {
  const scan = await scanWith({
    trigger_message_id: "missing-trigger", user_prompt: "new prompt",
    trigger_author: { entity_type: "user", entity_id: "pat", display_name: "Pat P.", status: "canonical" },
  });
  assert.equal(scan.isResuming, true);
  assert.equal(answers(), "missing-trigger");
  const msgs = useChatStore.getState().getBotState(bot).messages;
  const standIn = msgs.find((m) => m.id === "missing-trigger");
  assert.equal(standIn?.role, "user");
  assert.equal(standIn?.content, "new prompt");
  assert.equal(standIn?.author?.displayName, "Pat P.", "the stand-in names its sender");
});

test("non-agent resume without a trigger id falls back to the latest user message", async () => {
  const scan = await scanWith({ user_prompt: "new prompt" });
  assert.equal(scan.isResuming, true);
  assert.equal(answers(), "prior-user");
});

test("turns the history load already read are not requested again", async () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    requested.push(String(url));
    return reply({ turns: [], status: "streaming", ended_at: null, response: "" });
  }) as typeof fetch;
  try {
    const scan = await runResumeScan({
      selectedBot: bot, selectedUser: "operator", isAgent: false, mappedMessages: [],
      recentTurns: [{ id: turn, status: "streaming", ended_at: null, created_at: "2026-09-27T23:00:00Z",
        trigger_message_id: "t1", user_prompt: "hi" }] as never,
      unlockAndFollow: () => {},
    });
    assert.equal(scan.isResuming, true);
    assert.deepEqual(requested.filter((url) => url.startsWith("/api/chat/turn-logs?") && !url.includes("active_only")), []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
