import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { Message } from "../messageTypes";
import { finishedReply, useDirectReplies } from "./directReplies";

const user = (id: string): Message => ({ id, role: "user", content: "When does the moon set?" });
const reply = (id: string, to: string, content = "At 9:18 pm."): Message =>
  ({ id, role: "assistant", content, replyToMessageId: to });
const bot = (messages: Message[], turnToMessageId: Record<string, string> = {}) => ({ messages, turnToMessageId });

beforeEach(() => useDirectReplies.setState({ pending: [], shown: [] }));

describe("finishedReply", () => {
  it("finds the assistant row answering the /msg", () => {
    assert.equal(finishedReply(bot([user("u1"), reply("a1", "u1")]), [], "u1")?.id, "a1");
  });

  it("waits while that message's turn is still active", () => {
    assert.equal(finishedReply(bot([user("u1"), reply("a1", "u1")], { t1: "u1" }), ["t1"], "u1"), null);
  });

  it("ignores replies to other messages and empty rows", () => {
    assert.equal(finishedReply(bot([reply("a0", "u0"), reply("a1", "u1", "  ")]), [], "u1"), null);
    assert.equal(finishedReply(undefined, [], "u1"), null);
  });
});

describe("useDirectReplies.resolve", () => {
  const track = (messageId: string, botSlug: string) =>
    useDirectReplies.getState().track({ messageId, botSlug, prompt: "When does the moon set?" });

  it("shows a finished reply newest first when its chat isn't on screen", () => {
    track("u1", "alpha");
    track("u2", "beta");
    const bots = { alpha: bot([reply("a1", "u1")]), beta: bot([reply("a2", "u2")]) };
    const arrived = useDirectReplies.getState().resolve(bots, {}, () => false);
    assert.deepEqual(arrived.map((r) => r.messageId), ["u2", "u1"]);
    assert.deepEqual(useDirectReplies.getState().shown.map((r) => r.replyId), ["a2", "a1"]);
    assert.deepEqual(useDirectReplies.getState().pending, []);
  });

  it("drops the reply when the user is already on that bot's chat", () => {
    track("u1", "alpha");
    const arrived = useDirectReplies.getState().resolve({ alpha: bot([reply("a1", "u1")]) }, {}, (slug) => slug === "alpha");
    assert.deepEqual(arrived, []);
    assert.deepEqual([useDirectReplies.getState().pending, useDirectReplies.getState().shown], [[], []]);
  });

  it("keeps waiting until the reply finishes", () => {
    track("u1", "alpha");
    const running = { alpha: bot([reply("a1", "u1")], { t1: "u1" }) };
    assert.deepEqual(useDirectReplies.getState().resolve(running, { alpha: ["t1"] }, () => false), []);
    assert.equal(useDirectReplies.getState().pending.length, 1);
    assert.equal(useDirectReplies.getState().resolve(running, { alpha: [] }, () => false).length, 1);
  });

  it("takes the server's terminal text when the store never projected the reply (Lite mode)", () => {
    track("u1", "alpha");
    track("u2", "beta");
    const arrived = useDirectReplies.getState().resolveTerminal({ messageId: "u1", content: "At 9:18 pm.", replyId: "a1" }, () => false);
    assert.deepEqual(arrived.map((r) => [r.messageId, r.content, r.replyId]), [["u1", "At 9:18 pm.", "a1"]]);
    assert.deepEqual(useDirectReplies.getState().pending.map((p) => p.messageId), ["u2"]);
    // Once resolved, the store path can't show it a second time.
    assert.deepEqual(useDirectReplies.getState().resolve({ alpha: bot([reply("a1", "u1")]) }, {}, () => false), []);
    // On screen: dropped, not shown.
    assert.deepEqual(useDirectReplies.getState().resolveTerminal({ messageId: "u2", content: "Hi", replyId: null }, () => true), []);
    assert.equal(useDirectReplies.getState().shown.length, 1);
    assert.deepEqual(useDirectReplies.getState().pending, []);
  });

  it("dismisses one reply, or every reply from a bot whose chat opened", () => {
    track("u1", "alpha");
    track("u2", "alpha");
    track("u3", "beta");
    useDirectReplies.getState().resolve({
      alpha: bot([reply("a1", "u1"), reply("a2", "u2")]),
      beta: bot([reply("a3", "u3")]),
    }, {}, () => false);
    useDirectReplies.getState().dismiss("u3");
    assert.deepEqual(useDirectReplies.getState().shown.map((r) => r.messageId), ["u2", "u1"]);
    useDirectReplies.getState().dismissBot("alpha");
    assert.deepEqual(useDirectReplies.getState().shown, []);
  });
});
