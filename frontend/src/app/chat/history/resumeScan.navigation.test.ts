import assert from "node:assert/strict";
import test from "node:test";
import { runResumeScan } from "./resumeScan";
import { HistoryRequestOwner } from "./historyRequestOwner";
import { useChatStore } from "../useChatStore";

for (const stage of ["list", "detail"]) {
  test(`navigation revokes resume scan during ${stage} fetch`, async () => {
    const bot = `navigation-scan-${stage}`;
    const owner = new HistoryRequestOwner(bot);
    const request = owner.begin("replace")!;
    const pending = new Map<string, string>();
    let release!: () => void;
    let reached!: () => void;
    const started = new Promise<void>(resolve => { reached = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async input => {
      const detail = String(input).startsWith("/api/chat/turn-logs/");
      if ((stage === "detail") === detail) { reached(); await wait; }
      return Response.json(detail ? { response: "stale partial" } : {
        turns: [{ id: "old-turn", status: "streaming", trigger_message_id: "old-prompt",
          user_prompt: "must not inject", created_at: "2026-10-19T23:00:00Z" }],
      });
    };
    let mutations = 0;
    const mutate = () => { mutations++; };
    try {
      const scan = runResumeScan({
        selectedBot: bot, selectedUser: "operator", isAgent: true, mappedMessages: [],
        getPendingTurns: () => pending, bumpPendingTurns: mutate,
        resumeController: {} as Parameters<typeof runResumeScan>[0]["resumeController"],
        setIsLoading: mutate, setIsStreaming: mutate, setLastAnimation: mutate, unlockAndFollow: mutate,
        isCurrent: request.isCurrent,
      });
      await started;
      owner.invalidate();
      release();
      assert.equal((await scan).isResuming, false);
      assert.equal(pending.size, 0);
      assert.equal(mutations, 0);
      assert.equal(useChatStore.getState().getBotState(bot).messages.length, 0);
    } finally { globalThis.fetch = originalFetch; }
  });
}
