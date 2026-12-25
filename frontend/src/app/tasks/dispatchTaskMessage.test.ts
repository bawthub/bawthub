import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { dispatchTaskMessage } from "./dispatchTaskMessage";
import { queueActiveTurnMessage } from "../chat/stream/queueActiveTurnMessage";
import { SteerRequestError } from "../chat/stream/steerRequest";
import { useChatStore } from "../chat/useChatStore";
import { TURN_ENDED_UNSETTLED, useQueuedSteers } from "../chat/turns/queuedSteers";
import type { ActiveStream, ChatStreamContextValue } from "../chat/stream/ChatStreamContext";

const botId = "dispatch-fixture";
const bots = [{ slug: botId, agent_backend: "claude-code" }];
const message = { id: "feedback-id", role: "user" as const, content: "Review TASK-1080", timestamp: "2026-10-13T23:45:00Z" };
const input = {
  botId, userId: "operator", taskId: "task-id", isAgentBot: true, userMessage: message,
  requestMessages: [{ role: "user" as const, content: "FULL TASK INSTRUCTIONS\nScreenshot: https://example.test/image\nReview TASK-1080" }],
  forwardFullMessageList: true, augmentMemory: false,
};
const live = { botId, userId: "operator", userMessageId: "original-id", status: "streaming", content: "Existing answer" } as ActiveStream;
const turns = [{ id: "original-turn", trigger_message_id: "original-id" }];
const ok = { ok: true, persisted: true, can_escalate: true, can_cancel: true };
function context(streams: ChatStreamContextValue["streams"] = { original: live }) {
  const started: unknown[] = [];
  return { streams, started, startStream: async (args: unknown) => { started.push(args); } };
}
function fetcher(rows: object[] = turns, payload: object = ok, status = 200) {
  const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return String(url).includes("turn-logs")
      ? Response.json({ turns: rows }) : Response.json(payload, { status });
  };
  return { fetch, requests };
}
beforeEach(() => {
  useChatStore.getState().setMessages(botId, []);
  useChatStore.getState().setLastStreamUserMsgId(botId, "original-id");
  useChatStore.getState().setActiveStreamMessageId(botId, "original-id");
  useQueuedSteers.setState({ messages: {} });
});

test("busy review dispatch uses existing queue UI and preserves ongoing routing", async () => {
  const ctx = context(); const api = fetcher();
  await dispatchTaskMessage(ctx, bots, input, api.fetch);
  assert.equal(ctx.started.length, 0);
  assert.equal(api.requests.length, 2);
  assert.deepEqual(api.requests[1].body, {
    turnId: "original-turn", message: input.requestMessages[0].content, messageId: message.id,
    contentOffset: live.content.length, botId, userId: "operator",
  });
  const state = useChatStore.getState().getBotState(botId);
  assert.equal(state.activeStreamMessageId, "original-id");
  assert.equal(state.lastStreamUserMsgId, "original-id");
  assert.equal(ctx.streams.original, live);
  assert.equal(state.messages[0].content, message.content);
  assert.equal(state.messages[0].interruptSourceMessageId, "original-id");
  assert.deepEqual(useQueuedSteers.getState().messages[message.id], {
    botId, userId: "operator", turnId: "original-turn", state: "queued", canEscalate: true, canCancel: true,
    priority: undefined, recoverySince: undefined, separateTurn: false,
  });
});

test("normal composer uses the same queued message protocol", async () => {
  const api = fetcher();
  assert.equal(await queueActiveTurnMessage({ botId, userId: "operator", message, streams: { original: live }, fetcher: api.fetch }), true);
  assert.equal(api.requests[1].body?.message, message.content);
  assert.equal(useQueuedSteers.getState().messages[message.id].state, "queued");
});

test("idle task dispatch starts one stream with the unchanged prompt and task identity", async () => {
  const ctx = context(); const api = fetcher([]);
  await dispatchTaskMessage(ctx, bots, input, api.fetch);
  assert.deepEqual(ctx.started, [input]);
  assert.equal(api.requests.length, 1);
  assert.equal(useChatStore.getState().getBotState(botId).messages[0].interruptSourceMessageId, undefined);
  assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
});

// TASK-1344: `run_finishing` is the bridge refusing a steer after the run's
// final result, before anything was written, so it is just as definitive.
for (const detail of ["no_active_run", "run_finishing"]) {
  test(`confirmed ended-run race (${detail}) reuses the same message in exactly one fresh stream`, async () => {
    const ctx = context(); const api = fetcher(turns, { detail }, 409);
    await dispatchTaskMessage(ctx, bots, input, api.fetch);
    assert.deepEqual(ctx.started, [input]);
    assert.equal(api.requests.length, 2); // Lookup + one steer, never a retry.
    assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
  });
}

test("a run_finishing refusal hands the composer message back as a fresh turn", async () => {
  const api = fetcher(turns, { detail: "run_finishing" }, 409);
  assert.equal(await queueActiveTurnMessage({ botId, userId: "operator", message, streams: { original: live }, fetcher: api.fetch }), false);
  assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
});

for (const [status, detail] of [[409, "active_run_mismatch"], [504, "timeout"]] as const) {
  test(`${detail} never silently creates a second turn`, async () => {
    const ctx = context(); const api = fetcher(turns, { detail }, status);
    const errorMessage = detail === "active_run_mismatch"
      ? "The active reply changed while sending. Delivery is unconfirmed; your message has been kept."
      : detail;
    await assert.rejects(dispatchTaskMessage(ctx, bots, input, api.fetch), (error: unknown) => {
      assert.ok(error instanceof SteerRequestError);
      assert.equal(error.status, status);
      assert.equal(error.detail, detail);
      assert.equal(error.outcome, "uncertain");
      assert.equal(error.message, errorMessage);
      return true;
    });
    assert.equal(ctx.started.length, 0);
    assert.equal(api.requests.length, 2); // Lookup + one steer, never a retry.
    // Neither a timeout nor a changed reply proves that delivery never happened.
    assert.deepEqual(useQueuedSteers.getState().messages[message.id], {
      botId, userId: "operator", turnId: "original-turn", state: "uncertain",
      canEscalate: false, canCancel: false, error: errorMessage,
      priority: undefined, recoverySince: undefined,
    });
  });
}

test("genuinely ambiguous active turns still fail closed", async () => {
  const ctx = context(); const api = fetcher([...turns, { id: "other-turn", trigger_message_id: "other-id" }]);
  await assert.rejects(dispatchTaskMessage(ctx, bots, input, api.fetch), /multiple active turns/);
  assert.equal(api.requests.length, 1);
  assert.equal(ctx.started.length, 0);
});

test("dispatch without a mounted chat anchors to the server's original trigger", async () => {
  const ctx = context({}); const api = fetcher();
  await dispatchTaskMessage(ctx, bots, input, api.fetch);
  assert.equal(api.requests[1].body?.contentOffset, 0);
  assert.equal(useChatStore.getState().getBotState(botId).messages[0].interruptSourceMessageId, "original-id");
  assert.equal(ctx.started.length, 0);
});

test("maintenance queue acknowledgement removes provisional interrupt anchor", async () => {
  const ctx = context(); const api = fetcher(turns, { ...ok, queued: true });
  await dispatchTaskMessage(ctx, bots, input, api.fetch);
  assert.equal(ctx.started.length, 0);
  assert.equal(useChatStore.getState().getBotState(botId).messages[0].interruptSourceMessageId, undefined);
  assert.equal(useQueuedSteers.getState().messages[message.id].state, "queued");
  // TASK-1317: it is its own later turn, so the current turn ending must not settle it.
  useQueuedSteers.getState().turnEnded(botId, "original-turn");
  assert.equal(useQueuedSteers.getState().messages[message.id].state, "queued");
});

test("lifecycle events that beat HTTP acknowledgement keep their advanced state", async () => {
  const ctx = context(); const api = fetcher();
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (String(url) === "/api/chat/steer") {
      useQueuedSteers.getState().lifecycle({ message_id: message.id, bot_id: botId, user_id: "operator", state: "started" });
    }
    return api.fetch(url, init);
  };
  await dispatchTaskMessage(ctx, bots, input, fetch);
  assert.equal(useQueuedSteers.getState().messages[message.id].state, "started");
});

test("a turn that ends while the steer request is in flight settles it as uncertain on ACK (TASK-1317)", async () => {
  const ctx = context(); const api = fetcher();
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (String(url) === "/api/chat/steer") {
      // handleTurnComplete's two effects, landing while the entry is still "sending".
      useChatStore.getState().recordTurnCompletion({ botId, turnId: "original-turn", userId: "operator", status: "cancelled", ts: 1 });
      useQueuedSteers.getState().turnEnded(botId, "original-turn");
      assert.equal(useQueuedSteers.getState().messages[message.id].state, "sending");
    }
    return api.fetch(url, init);
  };
  try {
    await dispatchTaskMessage(ctx, bots, input, fetch);
    const entry = useQueuedSteers.getState().messages[message.id];
    assert.equal(entry.state, "uncertain");
    assert.equal(entry.error, TURN_ENDED_UNSETTLED);
  } finally {
    useChatStore.getState().clearTurnCompletion(botId, "original-turn");
  }
});

test("non-steering backend preserves its normal dispatch path", async () => {
  const ctx = context(); const api = fetcher();
  await dispatchTaskMessage(ctx, [{ slug: botId, agent_backend: "codex" }], input, api.fetch);
  assert.deepEqual(ctx.started, [input]);
  // The active-run lookup only: a run reporting no caps falls back to the hint.
  assert.deepEqual(api.requests.map((request) => request.url.includes("turn-logs")), [true]);
});

// TASK-1243: reported caps, not the backend name, pick the steer path.
test("a non-claude backend that reports next steers its active turn", async () => {
  const ctx = context(); const api = fetcher();
  await dispatchTaskMessage(ctx, [{ slug: botId, agent_backend: "codex", steer_capabilities: ["next"] }], input, api.fetch);
  assert.equal(ctx.started.length, 0);
  assert.equal(api.requests.length, 2);
  assert.match(api.requests[1].url, /\/api\/chat\/steer/);
});

test("a bot hint without next keeps the ordinary path for a run that reports no caps", async () => {
  const ctx = context(); const api = fetcher();
  await dispatchTaskMessage(ctx, [{ slug: botId, agent_backend: "claude-code", steer_capabilities: [] }], input, api.fetch);
  assert.deepEqual(ctx.started, [input]);
  assert.equal(api.requests.length, 1); // The lookup only; no /steer.
});

// Codex r1: the bot's profile can change while a run is in flight. The run's
// own pinned caps decide in both directions; the current hint never does.
test("a running steerable run keeps steering after the bot's hint loses next", async () => {
  const ctx = context(); const api = fetcher([{ ...turns[0], steer_caps: ["next"] }]);
  await dispatchTaskMessage(ctx, [{ slug: botId, agent_backend: "codex", steer_capabilities: [] }], input, api.fetch);
  assert.equal(ctx.started.length, 0, "the running steerable turn owns the message");
  assert.equal(api.requests.length, 2, "resolve the pinned caps, then steer");
  assert.match(api.requests[1].url, /\/api\/chat\/steer/);
});

test("a running unsteerable run queues after the bot's hint gains next", async () => {
  const ctx = context(); const api = fetcher([{ ...turns[0], steer_caps: [] }]);
  await dispatchTaskMessage(ctx, [{ slug: botId, agent_backend: "codex", steer_capabilities: ["next"] }], input, api.fetch);
  assert.deepEqual(ctx.started, [input]);
  assert.equal(api.requests.length, 1); // The lookup only; no /steer.
});

test("composer path: the run's caps beat a fallback hint without next", async () => {
  const api = fetcher([{ ...turns[0], steer_caps: ["next"] }]);
  assert.equal(await queueActiveTurnMessage({
    botId, userId: "operator", message, streams: { original: live }, fetcher: api.fetch, fallbackCaps: new Set(),
  }), true);
  assert.equal(api.requests.length, 2);
});

test("composer path: a run reporting no caps uses the fallback hint", async () => {
  const api = fetcher();
  assert.equal(await queueActiveTurnMessage({
    botId, userId: "operator", message, streams: { original: live }, fetcher: api.fetch, fallbackCaps: new Set(),
  }), false);
  assert.equal(api.requests.length, 1);
});

test("a run whose own caps lack next queues an ordinary send without a steer request", async () => {
  const api = fetcher([{ ...turns[0], steer_caps: [] }]);
  assert.equal(await queueActiveTurnMessage({ botId, userId: "operator", message, streams: { original: live }, fetcher: api.fetch }), false);
  assert.equal(api.requests.length, 1); // The lookup only; no /steer.
  assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
  assert.equal(useChatStore.getState().getBotState(botId).messages[0].interruptSourceMessageId, undefined);
});

test("a recovery steer refuses a run that can't take it instead of sending fresh", async () => {
  const api = fetcher([{ ...turns[0], steer_caps: ["next"] }]);
  await assert.rejects(
    queueActiveTurnMessage({
      botId, userId: "operator", message, streams: {}, fetcher: api.fetch,
      targetTurnId: "original-turn", priority: "now",
    }),
    /steer_priority_unsupported/,
  );
  assert.equal(api.requests.length, 1);
});

test("task buttons start bots through the server, and the project plan through shared send routing", () => {
  const read = (name: string) => readFileSync(new URL(`../(app)/(dashboard)/tasks/_components/${name}.tsx`, import.meta.url), "utf8");
  for (const name of ["ReviewPanel", "BotDispatchPanel", "PlanDispatchButton"]) {
    assert.doesNotMatch(read(name), /dispatchTaskMessage|startStream|useChatStream/, name);
  }
  assert.match(read("ProjectPlanButton"), /await dispatchTaskMessage\(chatStream, bots,/);
  // The composer's thread send checks the active run whatever the bot's hint says (TASK-1243).
  const senders = readFileSync(new URL("../chat/stream/useChatSenders.ts", import.meta.url), "utf8");
  assert.match(senders, /steerTurnId,\s*canSteer: true,\s*steerFallbackCaps: hintCaps,/);
  const composer = readFileSync(new URL("../chat/stream/useSendMessage.ts", import.meta.url), "utf8");
  assert.match(composer, /await queueActiveTurnMessage\(/);
  assert.doesNotMatch(composer, /fetch\("\/api\/chat\/steer"/);
});

test("stable actions resolve current streams at dispatch and report a queued receipt once", async () => {
  const ctx = context(); const api = fetcher();
  const outcomes: unknown[] = [];
  let reads = 0;
  await dispatchTaskMessage({ startStream: ctx.startStream, getStreamsForBot: (id) => {
    assert.equal(id, botId); reads++; return [live];
  } }, bots, { ...input, onDelivery: outcome => outcomes.push(outcome) }, api.fetch);
  assert.equal(reads, 1); assert.equal(ctx.started.length, 0);
  assert.deepEqual(outcomes, [{ ok: true, kind: "queued" }]);
  assert.equal(api.requests[1].body?.contentOffset, live.content.length);
});

for (const state of ["started", "completed", "uncertain", "cancelled", "refused"] as const) {
  test(`delivery receipt respects ${state} lifecycle beating the busy HTTP ACK`, async () => {
    const ctx = context(); const api = fetcher(); const outcomes: unknown[] = [];
    await dispatchTaskMessage(ctx, bots, { ...input, onDelivery: outcome => outcomes.push(outcome) }, async (url, init) => {
      if (String(url) === "/api/chat/steer") {
        useQueuedSteers.getState().lifecycle({ message_id: message.id, bot_id: botId, user_id: "operator", state });
      }
      return api.fetch(url, init);
    });
    assert.deepEqual(outcomes, [state === "started" ? { ok: true, kind: "admitted" }
      : state === "completed" ? { ok: true, kind: "complete" }
      : { ok: false, error: `Task dispatch ${state === "refused" ? "failed" : state}` }]);
    assert.equal(ctx.started.length, 0);
  });
}

test("a turn ending during ACK reports unconfirmed delivery instead of queued success", async () => {
  const ctx = context(); const api = fetcher(); const outcomes: unknown[] = [];
  try {
    await dispatchTaskMessage(ctx, bots, { ...input, onDelivery: outcome => outcomes.push(outcome) }, async (url, init) => {
      if (String(url) === "/api/chat/steer") {
        useChatStore.getState().recordTurnCompletion({ botId, turnId: "original-turn", userId: "operator", status: "cancelled", ts: 1 });
      }
      return api.fetch(url, init);
    });
    assert.deepEqual(outcomes, [{ ok: false, error: TURN_ENDED_UNSETTLED }]);
    assert.equal(ctx.started.length, 0);
  } finally { useChatStore.getState().clearTurnCompletion(botId, "original-turn"); }
});

test("unknown bot fails instead of bypassing queue handling", async () => {
  const ctx = context(); const api = fetcher();
  await assert.rejects(dispatchTaskMessage(ctx, [], input, api.fetch), /Bot details are unavailable/);
  assert.equal(ctx.started.length, 0);
  assert.equal(api.requests.length, 0);
});
