import assert from "node:assert/strict";
import test from "node:test";
import { RESUME_INSTRUCTION, resumeStalledTurn } from "./resumeTurn";
import { useQueuedSteers } from "./queuedSteers";
import { useChatStore } from "../useChatStore";
import { queueActiveTurnMessage } from "../stream/queueActiveTurnMessage";

const botId = "resume-tests";
const turnId = "turn-1";

interface Call { url: string; body?: Record<string, unknown> }

/** Real steer path against a fake server: turn lookup + one steer response. */
function harness({
  activeTurnId = turnId as string | null,
  lookupStatus = 200,
  steer = (): Response | Promise<Response> => Response.json({ ok: true, detail: "steered", persisted: true }),
} = {}) {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  useChatStore.getState().setMessages(botId, [{ id: "u1", role: "user", content: "do the thing" }]);
  useQueuedSteers.setState({ messages: {} });
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith("/api/chat/turn-logs")) {
      if (lookupStatus !== 200) return new Response("down", { status: lookupStatus });
      return Response.json({ turns: activeTurnId ? [{ id: activeTurnId, trigger_message_id: "u1" }] : [] });
    }
    if (url === "/api/chat/steer") return steer();
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  const run = () => resumeStalledTurn({
    botId, userId: "operator", turnId, since: 10, streams: {},
    steer: (args) => queueActiveTurnMessage({ ...args, fetcher }),
  });
  const steerCalls = () => calls.filter((call) => call.url === "/api/chat/steer");
  const resumeBubble = () => useChatStore.getState().getBotState(botId).messages
    .find((message) => message.content === RESUME_INSTRUCTION);
  return { run, calls, steerCalls, resumeBubble, fetcher };
}

test("resume sends one `now` steer to the stalled turn and keeps the timeline", async () => {
  const h = harness();
  assert.deepEqual(await h.run(), { outcome: "submitted" });
  const [call] = h.steerCalls();
  assert.equal(h.steerCalls().length, 1);
  assert.equal(call.body?.priority, "now");
  assert.equal(call.body?.allowQueue, false);
  assert.equal(call.body?.turnId, turnId);
  const bubble = h.resumeBubble();
  assert.ok(bubble, "the instruction stays on the timeline");
  assert.equal(useQueuedSteers.getState().messages[bubble.id!]?.state, "submitted");
  // Never a second completion.
  assert.equal(h.calls.some((call) => call.url === "/api/chat"), false);
});

test("an ended turn reports `ended` without steering or starting a new turn", async () => {
  const h = harness({ activeTurnId: null });
  const result = await h.run();
  assert.equal(result.outcome, "ended");
  assert.equal(h.steerCalls().length, 0);
  assert.equal(h.resumeBubble(), undefined);
});

test("a different active turn is never steered in the stalled one's place", async () => {
  const h = harness({ activeTurnId: "turn-2" });
  assert.equal((await h.run()).outcome, "ended");
  assert.equal(h.steerCalls().length, 0);
});

test("409 no_active_run is terminal: no fresh-turn fallback, bubble removed", async () => {
  const h = harness({ steer: () => Response.json({ detail: "no_active_run" }, { status: 409 }) });
  assert.deepEqual(await h.run(), { outcome: "ended", detail: "no_active_run" });
  assert.equal(h.steerCalls().length, 1);
  assert.equal(h.resumeBubble(), undefined);
  assert.deepEqual(useQueuedSteers.getState().messages, {});
});

test("409 run_finishing is terminal like no_active_run (TASK-1344)", async () => {
  const h = harness({ steer: () => Response.json({ detail: "run_finishing" }, { status: 409 }) });
  assert.deepEqual(await h.run(), { outcome: "ended", detail: "run_finishing" });
  assert.equal(h.steerCalls().length, 1);
  assert.equal(h.resumeBubble(), undefined);
  assert.deepEqual(useQueuedSteers.getState().messages, {});
});

test("an interrupt timeout is uncertain: kept and marked, never re-issued", async () => {
  const h = harness({ steer: () => Response.json({ detail: "steer_interrupt_timeout" }, { status: 502 }) });
  assert.deepEqual(await h.run(), { outcome: "uncertain", detail: "steer_interrupt_timeout" });
  assert.equal(h.steerCalls().length, 1);
  const bubble = h.resumeBubble();
  assert.ok(bubble);
  const entry = useQueuedSteers.getState().messages[bubble.id!];
  assert.equal(entry?.state, "uncertain");
  assert.equal(entry?.error, "steer_interrupt_timeout");
});

test("a lost connection is uncertain too", async () => {
  const h = harness({ steer: () => { throw new TypeError("network down"); } });
  assert.deepEqual(await h.run(), { outcome: "uncertain", detail: "network down" });
  assert.ok(h.resumeBubble());
});

test("refusals before delivery are rejected and leave no bubble", async () => {
  const unavailable = harness({ steer: () => Response.json({ detail: "Agent bridge unavailable" }, { status: 503 }) });
  assert.deepEqual(await unavailable.run(), { outcome: "rejected", detail: "Agent bridge unavailable" });
  assert.equal(unavailable.resumeBubble(), undefined);

  const lookupDown = harness({ lookupStatus: 500 });
  assert.equal((await lookupDown.run()).outcome, "rejected");
  assert.equal(lookupDown.steerCalls().length, 0);
  assert.equal(lookupDown.resumeBubble(), undefined);
});

test("repeated clicks after submission do not create another UUID or interrupt", async () => {
  const h = harness();
  await h.run();
  await h.run();
  assert.equal(h.steerCalls().length, 1);
});

test("concurrent clicks share the pending recovery", async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const h = harness({ steer: async () => { await wait; return Response.json({ ok: true }); } });
  const first = h.run();
  assert.deepEqual(await h.run(), { outcome: "pending" });
  release();
  await first;
  assert.equal(h.steerCalls().length, 1);
});

test("uncertainty blocks reissue even on a later stall episode", async () => {
  const h = harness({ steer: () => Response.json({ detail: "steer_interrupt_timeout" }, { status: 502 }) });
  await h.run();
  const result = await resumeStalledTurn({ botId, userId: "operator", turnId, since: 20, streams: {},
    steer: () => { throw new Error("must not reissue"); } });
  assert.equal(result.outcome, "uncertain");
  assert.equal(h.steerCalls().length, 1);
});

test("500 and malformed successful responses are uncertain, not rejected or recovered", async () => {
  for (const steer of [
    () => new Response("internal error", { status: 500 }),
    () => new Response("not JSON"),
    () => Response.json({ ok: false }),
  ]) {
    const h = harness({ steer });
    assert.equal((await h.run()).outcome, "uncertain");
    await h.run();
    assert.equal(h.steerCalls().length, 1);
  }
});

test("editable instruction and a phase change during lookup cannot interrupt active work", async () => {
  const h = harness();
  const args = { botId, userId: "operator", turnId, since: 10, streams: {}, instruction: "Inspect existing results before continuing.",
    steer: (input: Parameters<typeof queueActiveTurnMessage>[0]) => queueActiveTurnMessage({ ...input, fetcher: h.fetcher }) };
  assert.equal((await resumeStalledTurn({ ...args, canResume: () => false })).outcome, "rejected");
  assert.equal(h.steerCalls().length, 0);
  assert.deepEqual(useQueuedSteers.getState().messages, {});
  assert.equal((await resumeStalledTurn({ ...args, canResume: () => true })).outcome, "submitted");
  assert.equal(h.steerCalls()[0].body?.message, args.instruction);
});
