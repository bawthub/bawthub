import assert from "node:assert/strict";
import test from "node:test";

import { sendDirectMessage, type SendDirectMessageArgs } from "./sendDirectMessage";
import type { ActiveStream } from "../stream/streamTypes";
import type { DeliveryOutcome } from "../stream/deliveryOutcome";

type StartArgs = Parameters<SendDirectMessageArgs["chatStream"]["startStream"]>[0];

function harness(opts: { fail?: Error; outcome?: DeliveryOutcome; streams?: Partial<ActiveStream>[] } = {}) {
  const calls: StartArgs[] = [];
  const held = new Set<string>();
  const args = (patch: Partial<SendDirectMessageArgs> = {}): SendDirectMessageArgs => ({
    recipient: { slug: "agent-b", name: "Agent B", isAgent: true, color: "violet", avatar: "fixture-avatar" },
    body: "hello",
    userId: "viewer",
    hasAttachments: false,
    injectUserPrefix: true,
    ttsMode: false,
    chatStream: {
      startStream: async (req) => {
        calls.push(req);
        if (opts.fail) throw opts.fail;
        // Real startStream resolves on headers and settles later, detached.
        queueMicrotask(() => req.onDelivery?.(opts.outcome ?? { ok: true, kind: "queued" }));
      },
      getStreamsForBot: () => (opts.streams ?? []) as ActiveStream[],
    },
    acquire: (bot) => {
      if (held.has(bot)) return null;
      held.add(bot);
      return () => held.delete(bot);
    },
    ...patch,
  });
  return { calls, held, args };
}

test("sends once to the recipient as the viewer on its active conversation", async () => {
  const h = harness();
  const result = await sendDirectMessage(h.args());
  assert.equal(result.ok, true);
  assert.equal(h.calls.length, 1);
  const req = h.calls[0];
  assert.equal(req.botId, "agent-b");
  assert.equal(req.userId, "viewer");
  assert.equal(req.sessionId, null);
  assert.equal(req.isAgentBot, true);
  assert.equal(req.injectUserPrefix, true);
  assert.equal(req.userMessage.role, "user");
  assert.equal(req.userMessage.content, "hello");
  assert.equal(req.userMessage.author?.entityType, "user");
  assert.equal(req.userMessage.author?.entityId, "viewer");
  assert.equal(req.assistantAuthor?.entityType, "bot");
  assert.equal(req.assistantAuthor?.entityId, "agent-b");
  assert.equal(req.assistantAuthor?.color, "violet");
  assert.equal(req.assistantAuthor?.avatar, "fixture-avatar");
  assert.equal(h.held.size, 0, "submit gate released");
});

test("empty body, unknown recipient, missing user and attachments never send", async () => {
  const h = harness();
  const cases: Array<[Partial<SendDirectMessageArgs>, string]> = [
    [{ body: "   \n " }, "empty"],
    [{ recipient: null }, "unknown-recipient"],
    [{ userId: null }, "no-user"],
    [{ hasAttachments: true }, "attachments"],
  ];
  for (const [patch, reason] of cases) {
    const result = await sendDirectMessage(h.args(patch));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, reason);
  }
  assert.equal(h.calls.length, 0);
});

test("a busy agent recipient is still sent to (backend queues it)", async () => {
  const h = harness({ streams: [{ botId: "agent-b", status: "streaming" }] });
  const result = await sendDirectMessage(h.args());
  assert.equal(result.ok, true);
  assert.equal(h.calls.length, 1);
});

test("a plain chat bot mid-reply is refused instead of aborting that reply", async () => {
  const h = harness({ streams: [{ botId: "chat-c", status: "streaming" }] });
  const result = await sendDirectMessage(h.args({ recipient: { slug: "chat-c", name: "Chat C", isAgent: false } }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "busy");
  assert.equal(h.calls.length, 0);
});

test("a second send while one is in flight is rejected (no double post)", async () => {
  const h = harness();
  h.held.add("agent-b");
  const result = await sendDirectMessage(h.args());
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "in-flight");
  assert.equal(h.calls.length, 0);
});

test("a delivery failure is reported with the recipient and releases the gate", async () => {
  const h = harness({ fail: new Error("HTTP 503") });
  const result = await sendDirectMessage(h.args());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.reason, "failed");
    assert.match(result.message, /Agent B/);
    assert.match(result.message, /HTTP 503/);
  }
  assert.equal(h.calls.length, 1);
  assert.equal(h.held.size, 0);
});

test("HTTP 200 with an invalid queued ACK or body failure is not reported as sent", async () => {
  for (const error of ["Ordinary turn acknowledgement identity mismatch", "network error while reading body"]) {
    const h = harness({ outcome: { ok: false, error } });
    const result = await sendDirectMessage(h.args());
    assert.equal(result.ok, false, error);
    if (!result.ok) {
      assert.equal(result.reason, "failed");
      assert.match(result.message, new RegExp(error));
    }
    assert.equal(h.calls.length, 1);
    assert.equal(h.held.size, 0, "gate released after a late failure");
  }
});

test("success waits for the delivery outcome, not just the resolved start", async () => {
  let settle!: (o: DeliveryOutcome) => void;
  const h = harness();
  const pending = sendDirectMessage(h.args({
    chatStream: {
      startStream: async (req) => { settle = req.onDelivery!; },
      getStreamsForBot: () => [],
    },
  }));
  let done = false;
  void pending.then(() => { done = true; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(done, false, "still sending until an outcome arrives");
  settle({ ok: true, kind: "admitted" });
  assert.equal((await pending).ok, true);
});
