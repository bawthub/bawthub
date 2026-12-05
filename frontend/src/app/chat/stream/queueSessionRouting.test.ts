import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { queueActiveTurnMessage } from "./queueActiveTurnMessage";
import { SteerRequestError } from "./steerRequest";
import { useChatStore } from "../useChatStore";
import { useQueuedSteers } from "../turns/queuedSteers";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import type { ActiveStream } from "./streamTypes";

const botId = "owned-routing";
const message = { id: "owned-message", role: "user" as const, content: "Continue this conversation" };
const live = { botId, userId: "operator", userMessageId: "original-b", status: "streaming", content: "Original reply" } as ActiveStream;
const turn = (session_id: string | null = "A") => ({ id: "running", trigger_message_id: "trigger-a", session_id, steer_caps: ["next"] });
function api(row: object = turn(), payload: object = { ok: true, session_id: "A" }, status = 200) {
  const requests: { url: string; body?: Record<string, unknown> }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return String(url).includes("turn-logs") ? Response.json({ turns: [row] }) : Response.json(payload, { status });
  };
  return { fetcher, requests };
}
const send = (fetcher: typeof fetch, extra = {}) => queueActiveTurnMessage({
  botId, userId: "operator", message, streams: { cached: live }, sessionId: "A", fetcher, ...extra,
});
beforeEach(() => {
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(botId, "A");
  useChatStore.getState().setMessages(botId, []);
  useChatStore.getState().setLastStreamUserMsgId(botId, "original-b");
  useChatStore.getState().setActiveStreamMessageId(botId, "original-b");
  useQueuedSteers.setState({ messages: {} });
});

test("different durable session uses ordinary admission, never a steer or interrupt anchor", async () => {
  const server = api(turn("B"));
  assert.equal(await send(server.fetcher), false);
  assert.equal(server.requests.length, 1);
  const state = useChatStore.getState().getBotState(botId);
  assert.equal(state.messages[0].id, message.id);
  assert.equal(state.messages[0].interruptSourceMessageId, undefined);
  assert.equal(state.activeStreamMessageId, "original-b");
  assert.equal(state.lastStreamUserMsgId, "original-b");
  assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
});

test("same durable session carries pane intent and corrects a stale cached trigger", async () => {
  const server = api();
  assert.equal(await send(server.fetcher), true);
  assert.equal(server.requests[1].body?.sessionId, "A");
  assert.equal(server.requests[1].body?.turnId, "running");
  assert.equal(server.requests[1].body?.messageId, message.id);
  assert.equal(server.requests[1].body?.contentOffset, 0);
  assert.equal(useChatStore.getState().getBotState(botId).messages[0].interruptSourceMessageId, "trigger-a");
});

for (const atDelivery of [false, true]) {
  test(`unknown active session at ${atDelivery ? "delivery" : "lookup"} cannot fall back from exact-turn recovery`, async () => {
    const server = api(turn(atDelivery ? "A" : null), { detail: "session_unavailable" }, 409);
    await assert.rejects(send(server.fetcher, { targetTurnId: "running" }), error =>
      error instanceof SteerRequestError && error.detail === "session_unavailable" && error.outcome === "rejected");
    assert.equal(server.requests.length, atDelivery ? 2 : 1);
    if (atDelivery) assert.equal(server.requests[1].body?.allowQueue, false);
    assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
  });
}

for (const oldHtml of [false, true]) {
  test(`idle preview ${oldHtml ? "old HTML" : "JSON 503"} does not admit or retry a painted message`, async () => {
    const requests: string[] = [];
    useChatStore.getState().upsertMessage(botId, message);
    const fetcher: typeof fetch = async (url, init) => {
      requests.push(`${init?.method ?? "GET"} ${url}`);
      return oldHtml
        ? new Response("<!doctype html><title>House empty</title>", { headers: { "content-type": "text/html" } })
        : Response.json({ detail: "preview_unavailable" }, { status: 503 });
    };
    await assert.rejects(send(fetcher, { painted: true }),
      error => error instanceof SteerRequestError && error.outcome === "rejected" && /not sent/.test(error.message));
    assert.equal(requests.length, 1, "no retry, steer or ordinary admission POST");
    assert.match(requests[0], /^GET \/api\/chat\/turn-logs/);
    assert.deepEqual(useChatStore.getState().getBotState(botId).messages, []);
    assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
    assert.equal(message.id, "owned-message", "caller retains the same UUID");
  });
}

test("navigation during lookup cannot paint A into B or a different bot pane", async () => {
  const server = api();
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).includes("turn-logs")) {
      setCurrentDisplayedThread(botId, "B");
      setCurrentDisplayedThread("other-owned-bot", "A");
    }
    return server.fetcher(url, init);
  };
  assert.equal(await send(fetcher), true);
  assert.equal(server.requests[1].body?.sessionId, "A");
  assert.deepEqual(useChatStore.getState().getBotState(botId).messages, []);
  assert.deepEqual(useChatStore.getState().getBotState("other-owned-bot").messages, []);
});

test("definite server-side session race falls back once with the same identity, without a steer entry", async () => {
  const server = api(turn(), { detail: "session_mismatch" }, 409);
  assert.equal(await send(server.fetcher), false);
  assert.equal(server.requests.length, 2);
  assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
  assert.equal(useChatStore.getState().getBotState(botId).messages[0].id, message.id);
  assert.equal(useChatStore.getState().getBotState(botId).messages[0].interruptSourceMessageId, undefined);
});

for (const [status, detail] of [[504, "timeout"], [502, "session_mismatch"], [502, "session_unavailable"]] as const) {
  test(`${status} ${detail} is uncertain: never an ordinary fallback or duplicate delivery`, async () => {
    const server = api(turn(), { detail }, status);
    await assert.rejects(send(server.fetcher), error => error instanceof SteerRequestError && error.outcome === "uncertain");
    assert.equal(server.requests.length, 2);
    assert.equal(useQueuedSteers.getState().messages[message.id].state, "uncertain");
  });
}

for (const session_id of [undefined, "B"]) {
  test(`missing/different canonical ACK (${session_id}) is uncertain, not retryable`, async () => {
    const server = api(turn(), { ok: true, session_id });
    await assert.rejects(send(server.fetcher), error => error instanceof SteerRequestError && error.outcome === "uncertain");
    assert.equal(server.requests.length, 2);
    assert.equal(useQueuedSteers.getState().messages[message.id].state, "uncertain");
  });
}

test("exact-turn recovery cannot turn a session mismatch into ordinary admission", async () => {
  const server = api(turn("B"));
  await assert.rejects(send(server.fetcher, { targetTurnId: "running" }), /session_mismatch/);
  assert.equal(server.requests.length, 1);
});

test("TASK-774: images ride a steer to a run pinned with the images capability", async () => {
  const server = api({ ...turn(), steer_caps: ["images", "next"] });
  assert.equal(await send(server.fetcher, { attachmentIds: ["ma_1"] }), true);
  assert.deepEqual(server.requests[1].body?.attachmentIds, ["ma_1"]);
});

test("TASK-774: a run without the images capability takes the images as the next turn", async () => {
  const server = api();
  assert.equal(await send(server.fetcher, { attachmentIds: ["ma_1"] }), false);
  assert.equal(server.requests.length, 1);
  assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
});

test("TASK-774: a server images refusal or unresolved upload falls back once", async () => {
  for (const [status, detail] of [[409, "steer_images_unsupported"], [422, "steer_attachment_unresolved"]] as const) {
    const server = api({ ...turn(), steer_caps: ["images", "next"] }, { detail }, status);
    assert.equal(await send(server.fetcher, { attachmentIds: ["ma_1"] }), false, detail);
    assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
  }
});

test("TASK-1412: a steer refused behind the user's own queued send falls back to an ordinary send", async () => {
  const server = api(turn(), { detail: "queued_send_ahead" }, 409);
  assert.equal(await send(server.fetcher), false);
  assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
  // The bubble is the queued message, not an interrupt anchor in the old turn.
  const [bubble] = useChatStore.getState().getBotState(botId).messages;
  assert.equal(bubble.id, message.id);
  assert.equal(bubble.interruptSourceMessageId, undefined);
});

// TASK-2067: the composer paints the bubble before the lookup returns.
const paintedSend = (fetcher: typeof fetch, extra = {}) => {
  useChatStore.getState().upsertMessage(botId, message);
  return send(fetcher, { painted: true, ...extra });
};

test("TASK-2067: a painted steer is visible during the lookup and anchored after it", async () => {
  const server = api();
  let seenDuringLookup: (string | undefined)[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).includes("turn-logs")) seenDuringLookup = useChatStore.getState().getBotState(botId).messages.map((m) => m.id);
    return server.fetcher(url, init);
  };
  assert.equal(await paintedSend(fetcher), true);
  assert.deepEqual(seenDuringLookup, [message.id]);
  const messages = useChatStore.getState().getBotState(botId).messages;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].interruptSourceMessageId, "trigger-a");
});

test("TASK-2067: a lookup rejection withdraws the painted bubble", async () => {
  const server = api(turn(null));
  await assert.rejects(paintedSend(server.fetcher, { targetTurnId: "running" }), (error) => error instanceof SteerRequestError && error.outcome === "rejected");
  assert.deepEqual(useChatStore.getState().getBotState(botId).messages, []);
  assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
});

test("TASK-2067: navigating away during the lookup withdraws the painted bubble", async () => {
  const server = api();
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).includes("turn-logs")) setCurrentDisplayedThread(botId, "B");
    return server.fetcher(url, init);
  };
  assert.equal(await paintedSend(fetcher), true);
  assert.deepEqual(useChatStore.getState().getBotState(botId).messages, []);
});

test("TASK-2067: an uncertain delivery keeps the painted bubble (never implies unsent)", async () => {
  const server = api(turn(), { detail: "upstream timeout" }, 504);
  await assert.rejects(paintedSend(server.fetcher), (error) => error instanceof SteerRequestError && error.outcome === "uncertain");
  assert.equal(useChatStore.getState().getBotState(botId).messages[0]?.id, message.id);
});

test("TASK-2067: ordinary admission keeps the painted bubble without an anchor", async () => {
  const server = api(turn("B"));
  assert.equal(await paintedSend(server.fetcher), false);
  const messages = useChatStore.getState().getBotState(botId).messages;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].interruptSourceMessageId, undefined);
});

for (const state of ["started", "completed"]) {
  for (const failure of ["active_run_mismatch", "no_active_run", "session_unavailable", "timeout", "network", "wrong_ack"]) {
    test(`exact ${state} receipt wins over late ${failure}, without fallback or lost Stop target`, async () => {
      const server = api(turn(), failure === "wrong_ack" ? { ok: true, session_id: "B" } : { detail: failure },
        failure === "timeout" ? 504 : failure === "wrong_ack" ? 200 : 409);
      const fetcher: typeof fetch = async (url, init) => {
        if (String(url) === "/api/chat/steer") {
          useQueuedSteers.getState().lifecycle({ message_id: message.id, bot_id: botId, user_id: "operator", state });
          if (failure === "network") throw new Error("Connection lost");
        }
        return server.fetcher(url, init);
      };
      assert.equal(await paintedSend(fetcher), true, "the caller must not start an ordinary send");
      assert.equal(server.requests.length, failure === "network" ? 1 : 2);
      assert.equal(useQueuedSteers.getState().messages[message.id].state, state);
      const bot = useChatStore.getState().getBotState(botId);
      assert.equal(bot.messages.length, 1);
      assert.equal(bot.messages[0].id, message.id);
      assert.equal(bot.activeStreamMessageId, "original-b");
      assert.equal(bot.lastStreamUserMsgId, "original-b");
    });
  }
}

test("a delivery mismatch keeps the original identity with readable uncertainty, never a resend", async () => {
  const server = api(turn(), { detail: "active_run_mismatch" }, 409);
  await assert.rejects(paintedSend(server.fetcher), error => {
    assert.ok(error instanceof SteerRequestError);
    assert.equal(error.outcome, "uncertain");
    assert.equal(error.detail, "active_run_mismatch");
    assert.match(error.message, /Delivery is unconfirmed/);
    assert.doesNotMatch(error.message, /active_run_mismatch/);
    return true;
  });
  assert.equal(server.requests.length, 2);
  const entry = useQueuedSteers.getState().messages[message.id];
  assert.equal(entry.state, "uncertain");
  assert.match(entry.error ?? "", /Delivery is unconfirmed/);
  assert.equal(useChatStore.getState().getBotState(botId).messages[0].id, message.id);
  const lookup = new SteerRequestError(409, "active_run_mismatch", "lookup");
  assert.equal(lookup.outcome, "ended");
  assert.match(lookup.message, /original reply is no longer available/);
});

for (const evidence of ["queued", "wrong_bot", "wrong_user", "wrong_message", "wrong_target"]) {
  test(`${evidence} is not proof of this message's delivery`, async () => {
    const server = api(turn(), { detail: "active_run_mismatch" }, 409);
    const fetcher: typeof fetch = async (url, init) => {
      if (String(url) === "/api/chat/steer") {
        const store = useQueuedSteers.getState();
        if (evidence === "wrong_target") store.begin(message.id, { botId, userId: "operator", turnId: "other-turn" });
        store.lifecycle({
          message_id: evidence === "wrong_message" ? "other-message" : message.id,
          bot_id: evidence === "wrong_bot" ? "other-bot" : botId,
          user_id: evidence === "wrong_user" ? "other-user" : "operator",
          state: evidence === "queued" ? "queued" : "started",
        });
      }
      return server.fetcher(url, init);
    };
    await assert.rejects(send(fetcher), error => error instanceof SteerRequestError && error.outcome === "uncertain");
    assert.equal(server.requests.length, 2);
  });
}

for (const detail of ["no_active_run", "Turn is no longer active"]) test(`unbound pre-dispatch refusal (${detail}) takes ordinary admission with the same message UUID`, async () => {
  const server = api(turn(), { detail }, 409);
  assert.equal(await paintedSend(server.fetcher), false);
  assert.equal(server.requests[1].body?.messageId, message.id);
  assert.equal(useQueuedSteers.getState().messages[message.id], undefined);
  const [bubble] = useChatStore.getState().getBotState(botId).messages;
  assert.equal(bubble.id, message.id);
  assert.equal(bubble.interruptSourceMessageId, undefined);
});
