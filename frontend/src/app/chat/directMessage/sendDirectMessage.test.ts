import assert from "node:assert/strict";
import test from "node:test";

import { sendDirectMessage, sendToAll, type SendDirectMessageArgs } from "./sendDirectMessage";
import type { ActiveStream } from "../stream/streamTypes";
import type { DeliveryOutcome } from "../stream/deliveryOutcome";

type StartArgs = Parameters<SendDirectMessageArgs["chatStream"]["startStream"]>[0];

function img(name: string, kind: "image" | "file" = "image") {
  return { id: name, file: new File(["x"], name, { type: kind === "image" ? "image/png" : "application/pdf" }), kind,
    previewUrl: "", dataUrl: kind === "image" ? "data:image/png;base64,eA==" : "" } as const;
}

function harness(opts: { fail?: Error; outcome?: DeliveryOutcome; streams?: Partial<ActiveStream>[] } = {}) {
  const calls: StartArgs[] = [];
  const held = new Set<string>();
  const args = (patch: Partial<SendDirectMessageArgs> = {}): SendDirectMessageArgs => ({
    recipient: { slug: "agent-b", name: "Agent B", isAgent: true, color: "violet", avatar: "fixture-avatar" },
    body: "hello",
    userId: "viewer",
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
    // Idle target by default: nothing to steer, so the ordinary route runs.
    steer: async () => false,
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

test("empty body, unknown recipient and missing user never send", async () => {
  const h = harness();
  const cases: Array<[Partial<SendDirectMessageArgs>, string]> = [
    [{ body: "   \n " }, "empty"],
    [{ recipient: null }, "unknown-recipient"],
    [{ userId: null }, "no-user"],
    [{ recipient: { slug: "p", name: "P", isAgent: false, isPrivate: true }, body: "x", attachments: [img("a.pdf", "file")] }, "attachments"],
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

test("send to all: one send per bot, failures named, refusals before any send", async () => {
  const bots = [{ name: "One" }, { name: "Two" }, { name: "Three" }];
  const sentTo: string[] = [];
  const ok = (b: { name: string }) => {
    sentTo.push(b.name);
    return Promise.resolve({ ok: true as const, recipient: { slug: b.name, name: b.name, isAgent: true }, queued: false, messageId: b.name });
  };
  const draft = { body: "hi", userId: "viewer", hasAttachments: false };

  const all = await sendToAll(bots, ok, draft);
  assert.deepEqual(sentTo, ["One", "Two", "Three"]);
  assert.equal(all.sent.length, 3);
  assert.equal(all.error, null);

  sentTo.length = 0;
  for (const bad of [{ body: "  " }, { userId: null }]) {
    const r = await sendToAll(bots, ok, { ...draft, ...bad });
    assert.equal(r.sent.length, 0);
    assert.ok(r.error);
  }
  sentTo.length = 0;
  const imageOnly = await sendToAll(bots, ok, { body: "", userId: "viewer", hasAttachments: true });
  assert.equal(imageOnly.error, null, "images with no text go to every bot");
  assert.deepEqual(sentTo, ["One", "Two", "Three"]);
  sentTo.length = 0;
  assert.deepEqual((await sendToAll([], ok, draft)).error?.reason, "unknown-recipient");
  assert.deepEqual(sentTo, [], "refusals never reach a bot");

  const someFail = (b: { name: string }) => b.name === "One"
    ? ok(b)
    : Promise.resolve({ ok: false as const, reason: "failed" as const, message: `Couldn't send to ${b.name}: down` });
  const partial = await sendToAll(bots, someFail, draft);
  assert.equal(partial.sent.length, 1);
  assert.equal(partial.error?.message, "Couldn't send to Two, Three.");
  const oneFail = await sendToAll(bots.slice(0, 2), someFail, draft);
  assert.equal(oneFail.error?.message, "Couldn't send to Two: down");
});

const uploaded = (assetId: string) => ({ assetId, kind: "image", mimeType: "image/png", urls: { original: `/u/${assetId}` } });

test("image-only and image+text: uploaded for the recipient and sent as its composer would", async () => {
  for (const body of ["", "look"]) {
    const h = harness();
    const targets: string[] = [];
    const result = await sendDirectMessage(h.args({
      body,
      attachments: [img("a.png"), img("b.png")],
      upload: async (i, opts) => { targets.push(`${opts.targetBot}:${opts.entityId}`); return uploaded(`id-${i.id}`) as never; },
    }));
    assert.equal(result.ok, true);
    assert.deepEqual(targets, ["agent-b:viewer", "agent-b:viewer"]);
    const msg = h.calls[0].userMessage;
    assert.equal(msg.content, body);
    assert.deepEqual(msg.attachmentIds, ["id-a.png", "id-b.png"]);
    assert.equal(msg.attachments?.length, 2);
  }
});

test("a failed upload sends nothing, so the draft and images stay", async () => {
  const h = harness();
  const result = await sendDirectMessage(h.args({ attachments: [img("a.png")], upload: async () => { throw new Error("upload down"); } }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "failed");
  assert.equal(h.calls.length, 0);
  assert.equal(h.held.size, 0);
});

test("a private recipient gets images inline, never uploaded", async () => {
  const h = harness();
  const result = await sendDirectMessage(h.args({
    recipient: { slug: "priv", name: "Priv", isAgent: false, isPrivate: true },
    attachments: [img("a.png")],
    upload: async () => { throw new Error("must not upload"); },
  }));
  assert.equal(result.ok, true);
  const msg = h.calls[0].userMessage;
  assert.equal(msg.attachmentIds, undefined);
  assert.equal(msg.inlineParts?.length, 1);
});

test("multi-recipient: each bot gets its own upload scoped to it", async () => {
  const h = harness();
  const targets: string[] = [];
  const upload = async (_i: unknown, o: { targetBot: string }) => { targets.push(o.targetBot); return uploaded(`id-${o.targetBot}`) as never; };
  const bots = [{ slug: "one", name: "One", isAgent: true }, { slug: "two", name: "Two", isAgent: true }];
  const out = await sendToAll(bots, (bot) => sendDirectMessage(h.args({ recipient: bot, body: "", attachments: [img("a.png")], upload })),
    { body: "", userId: "viewer", hasAttachments: true });
  assert.equal(out.error, null);
  assert.deepEqual(targets, ["one", "two"]);
  assert.deepEqual(h.calls.map((c) => c.userMessage.attachmentIds), [["id-one"], ["id-two"]]);
});

test("TASK-3660: a busy agent bot gets the /msg steered into its running turn, images included", async () => {
  const h = harness();
  const steers: Array<Parameters<NonNullable<SendDirectMessageArgs["steer"]>>[0]> = [];
  const result = await sendDirectMessage(h.args({
    attachments: [img("shot.png")],
    upload: async () => ({ assetId: "ma_fixture", url: "/u/ma_fixture", mimeType: "image/png", filename: "shot.png" }) as never,
    steer: async (req) => { steers.push(req); return true; },
  }));
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.queued, false);
  assert.equal(h.calls.length, 0, "no separate queued turn");
  assert.equal(steers.length, 1);
  assert.equal(steers[0].botId, "agent-b");
  assert.deepEqual(steers[0].attachmentIds, ["ma_fixture"]);
  assert.equal(steers[0].message.content, "hello");
  assert.equal(h.held.size, 0);
});

test("TASK-3660: a send that can't steer takes the queued route under the same message ID", async () => {
  const h = harness();
  let steeredId = "";
  const result = await sendDirectMessage(h.args({ steer: async (req) => { steeredId = req.message.id; return false; } }));
  assert.equal(result.ok, true);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].userMessage.id, steeredId);
});

test("TASK-3660: a plain chat bot never takes the steer path", async () => {
  const h = harness();
  let steered = false;
  await sendDirectMessage(h.args({
    recipient: { slug: "chat-c", name: "Chat C", isAgent: false },
    steer: async () => { steered = true; return true; },
  }));
  assert.equal(steered, false);
  assert.equal(h.calls.length, 1);
});
