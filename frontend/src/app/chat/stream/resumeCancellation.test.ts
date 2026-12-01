import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { isPendingTurn, terminalTurnStatus } from "../turnLogs";
import { runResumeScan } from "../history/resumeScan";
import { useResumeController, type ResumeController } from "./useResumeController";
import { useChatStore } from "../useChatStore";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { emitAppResync } from "./appResync";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
const botId = "resume-cancellation-tests";
const noop = () => {};

function reset() {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {}, sseStatus: "reconnecting" });
}

test("shared lifecycle classification keeps cancelling nonterminal, including inconsistent timestamps", () => {
  for (const status of ["streaming", "running", "pending", "cancelling"]) {
    assert.equal(isPendingTurn({ status, ended_at: null }), true);
    assert.equal(terminalTurnStatus({ status, ended_at: null }), null);
  }
  assert.equal(terminalTurnStatus({ status: "cancelling", ended_at: "2026-09-27T00:00:00Z" }), null);
  assert.equal(terminalTurnStatus({ status: "cancelled", ended_at: null }), null);
  assert.equal(terminalTurnStatus({}), null);
  assert.equal(terminalTurnStatus({ status: "unrecognized" }), null);
  for (const status of ["completed", "cancelled", "timeout", "error"] as const) {
    assert.equal(isPendingTurn({ status, ended_at: "2026-09-27T00:00:00Z" }), false);
    assert.equal(terminalTurnStatus({ status, ended_at: "2026-09-27T00:00:00Z" }), status);
  }
  assert.equal(terminalTurnStatus({ status: "ok", ended_at: "2026-09-27T00:00:00Z" }), "completed");
});

for (const isAgent of [true, false]) {
  test(`reload resumes a cancelling ${isAgent ? "agent" : "plain HTTP"} turn and preserves partial text`, async (t) => {
    reset();
    const pending = new Map<string, string>();
    let resumeId: string | null = null;
    let streaming = false;
    t.mock.method(globalThis, "fetch", async (url: unknown) => String(url).includes("?")
      ? Response.json({ turns: [{ id: "cancel-me", status: "cancelling", ended_at: null, trigger_message_id: "user", user_prompt: "go", created_at: "2026-09-27T00:00:00Z" }] })
      : Response.json({ response: "unfinished answer", reasoning: "unfinished reasoning" }));
    const result = await runResumeScan({
      selectedBot: botId, selectedUser: "operator", isAgent,
      mappedMessages: [{ id: "user", role: "user", content: "go" }],
      getPendingTurns: () => pending, bumpPendingTurns: noop,
      resumeController: { setResumeTurnId: (id: string | null) => { resumeId = id; } } as ResumeController,
      setIsStreaming: (value) => { streaming = value; }, setIsLoading: noop,
      setLastAnimation: noop, unlockAndFollow: noop,
    });
    assert.equal(result.isResuming, true);
    assert.equal(streaming, true);
    assert.deepEqual(result.pendingTurnTriggerMsgIds, ["user"]);
    assert.equal(isAgent ? pending.has("cancel-me") : resumeId === "cancel-me", true);
    const bot = useChatStore.getState().getBotState(botId);
    assert.equal(bot.partialResponseByUserMsgId.user, "unfinished answer");
    assert.equal(bot.partialReasoningByUserMsgId.user, "unfinished reasoning");
    assert.deepEqual(useChatStore.getState().turnCompletions, {});
  });
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

test("resume watch keeps cancelling/missing targets alive and delivers the actual terminal status once", async (t) => {
  reset();
  // TASK-1184: no interval. The watch reads once at start and once per
  // app:resync; `tick` is a resync.
  t.mock.method(globalThis, "setInterval", () => assert.fail("the resume watch must not poll"));
  const tick = async () => {
    emitAppResync({ reason: "reconnect", gapMs: 0 });
    await settle();
  };
  const pending = new Map([["cancel-me", "user"], ["missing", "missing-user"]]);
  let controller!: ResumeController;
  let activityRefreshes = 0;
  function Capture() {
    controller = useResumeController({ getIsAgentBot: () => true, getPendingTurnsForBot: () => pending,
      fetchToolActivity: () => { activityRefreshes++; } });
    return null;
  }
  renderToString(createElement(Capture));
  const watching = () => controller.isPollingForOther("some-other-bot");
  const events: TurnCompleteEvent[] = [];
  const listener = (e: Event) => { events.push((e as CustomEvent<TurnCompleteEvent>).detail); };
  window.addEventListener("app:turn-complete", listener);
  let turns: Array<{ id: string; status: string; ended_at?: string | null; trigger_message_id?: string }> = [
    { id: "cancel-me", status: "cancelling", ended_at: null, trigger_message_id: "user" },
    { id: "unrelated", status: "ok", ended_at: "2026-09-27T00:00:00Z" },
  ];
  let recoveredMissing: (typeof turns)[number] | null = null;
  const detailLookups: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    if (String(url).includes("?")) return Response.json({ turns });
    detailLookups.push(String(url));
    return recoveredMissing && String(url).endsWith("/missing")
      ? Response.json(recoveredMissing) : new Response(null, { status: 404 });
  });
  try {
    controller.setResumeTurnId("cancel-me");
    controller.start({ bot: botId, user: "operator" });
    await settle(); // the read at start
    assert.equal(activityRefreshes, 1);
    assert.equal(events.length, 0);
    assert.equal(watching(), true);
    assert.equal(controller.getResumeTurnId(), "cancel-me");
    turns = [];
    await tick();
    assert.equal(events.length, 0, "missing recent rows are not completed turns");
    assert.equal(watching(), true);
    turns = [{ id: "cancel-me", status: "cancelled", ended_at: "2026-09-27T00:00:01Z", trigger_message_id: "user" }];
    await tick();
    assert.deepEqual(events.map((event) => [event.turn_id, event.status]), [["cancel-me", "cancelled"]]);
    assert.equal(useChatStore.getState().turnCompletions[`${botId}:cancel-me`].status, "cancelled");
    assert.equal(watching(), true, "the missing sibling still needs recovery");
    assert.equal(controller.getResumeTurnId(), null);
    await tick();
    assert.equal(events.length, 1, "duplicate rows do not replay completion");
    recoveredMissing = { id: "missing", status: "error", ended_at: "2026-09-27T00:00:02Z" };
    await tick();
    assert.deepEqual(events.map((event) => event.status), ["cancelled", "error"]);
    assert.ok(detailLookups.some((url) => url.endsWith("/missing")), "exact detail recovers a turn outside the recent window");
    assert.equal(watching(), false, "the watch ends once every target is terminal");
    const lookups = detailLookups.length;
    await tick();
    assert.equal(detailLookups.length, lookups, "a stopped watch ignores later resyncs");
  } finally {
    window.removeEventListener("app:turn-complete", listener);
    controller.stop();
  }
});
