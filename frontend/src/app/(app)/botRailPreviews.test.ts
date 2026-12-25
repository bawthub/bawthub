import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BotChatState, Message } from "../chat/useChatStore";
import { canonicalMessageAuthor, type MessageAuthorEntityType } from "../chat/messageAuthor";
import { EMPTY_BOT_PREVIEWS, assistantTurnOrigin, makeBotPreviewsSelector } from "./botRailPreviews";

function msg(id: string, role: "user" | "assistant", content: string): Message {
  return { id, role, content } as Message;
}

function botsWith(messages: Message[], extra: Partial<BotChatState> = {}): Record<string, BotChatState> {
  return { vex: { messages, ...extra } as BotChatState };
}

describe("makeBotPreviewsSelector", () => {
  it("keeps the same object when the store changes but previews do not", () => {
    const select = makeBotPreviewsSelector("assistant");
    const messages = [msg("u1", "user", "hi"), msg("a1", "assistant", "hello there")];
    const first = select({ bots: botsWith(messages) });
    assert.deepEqual(first, { vex: { key: "a1", snippet: "hello there", origin: "unknown" } });

    // A new bots map (e.g. a streaming flag/activity update) with the same
    // last messages must not produce a new identity → no rail re-render.
    const second = select({ bots: botsWith(messages, { isLoading: true } as Partial<BotChatState>) });
    assert.equal(second, first);
  });

  it("returns a new object when a preview snippet changes", () => {
    const select = makeBotPreviewsSelector("assistant");
    const first = select({ bots: botsWith([msg("a1", "assistant", "partial")]) });
    const second = select({ bots: botsWith([msg("a1", "assistant", "partial answer")]) });
    assert.notEqual(second, first);
    assert.equal(second.vex.snippet, "partial answer");
  });

  it("returns a new object when the last message changes", () => {
    const select = makeBotPreviewsSelector("user");
    const first = select({ bots: botsWith([msg("u1", "user", "same")]) });
    const second = select({ bots: botsWith([msg("u2", "user", "same")]) });
    assert.notEqual(second, first);
    assert.equal(second.vex.key, "u2");
  });

  it("uses the shared empty record when no bot has a preview", () => {
    const select = makeBotPreviewsSelector("assistant");
    assert.equal(select({ bots: botsWith([msg("u1", "user", "only user")]) }), EMPTY_BOT_PREVIEWS);
  });
});

// TASK-2001: the unread dot only counts replies to turns a person started.
describe("assistantTurnOrigin", () => {
  const from = (id: string, type: MessageAuthorEntityType, who: string, content = "x"): Message =>
    ({ id, role: "user", content, author: canonicalMessageAuthor(type, who) }) as Message;
  const reply = (id: string, replyTo?: string): Message =>
    ({ id, role: "assistant", content: "ok", replyToMessageId: replyTo }) as Message;

  it("is user for a reply to Operator's message", () => {
    const messages = [from("u1", "user", "operator"), reply("a1", "u1")];
    assert.equal(assistantTurnOrigin(messages, 1), "user");
  });

  it("is other for bot deliveries, wake-ups and system continuations", () => {
    for (const [type, who] of [["bot", "snark"], ["bot", "system"], ["bot", "nova"], ["system", "approval-continuation:mcp"]] as const) {
      const messages = [from("u1", type, who), reply("a1", "u1")];
      assert.equal(assistantTurnOrigin(messages, 1), "other", `${type}:${who}`);
    }
  });

  it("is user for a reminder the user asked for, whoever wrote its prompt", () => {
    const origin = { schedule_id: "s", occurrence_id: "r", scheduled_for: "2026-01-01T00:00:00Z" };
    const wake = from("w1", "bot", "nova");
    assert.equal(assistantTurnOrigin([{ ...wake, scheduler: { ...origin, for_user: true } }, reply("a1", "w1")], 1), "user");
    assert.equal(assistantTurnOrigin([{ ...wake, scheduler: origin }, reply("a1", "w1")], 1), "other");
  });

  it("follows replyToMessageId past a later message from someone else", () => {
    const messages = [from("u1", "user", "operator"), from("d1", "bot", "gavel"), reply("a1", "u1")];
    assert.equal(assistantTurnOrigin(messages, 2), "user");
    const reversed = [from("d1", "bot", "gavel"), from("u1", "user", "operator"), reply("a1", "d1")];
    assert.equal(assistantTurnOrigin(reversed, 2), "other");
  });

  it("falls back to the nearest earlier user row without replyToMessageId", () => {
    const messages = [from("d1", "bot", "gavel"), from("u1", "user", "operator"), reply("a1")];
    assert.equal(assistantTurnOrigin(messages, 2), "user");
  });

  it("is user when a person steered that exact bot-triggered turn", () => {
    const steer = { ...from("s1", "user", "operator"), interruptSourceMessageId: "d1" } as Message;
    assert.equal(assistantTurnOrigin([from("d1", "bot", "snark"), steer, reply("a1", "d1")], 2), "user");
    assert.equal(assistantTurnOrigin([from("d1", "bot", "snark"), reply("a1", "d1"), steer], 1), "user");
  });

  it("does not reclassify on unrelated user rows or a bot steer", () => {
    const otherTurnSteer = { ...from("s1", "user", "operator"), interruptSourceMessageId: "d0" } as Message;
    const botSteer = { ...from("s2", "bot", "gavel"), interruptSourceMessageId: "d1" } as Message;
    const messages = [from("d0", "bot", "rook"), from("u0", "user", "operator"), otherTurnSteer, from("d1", "bot", "snark"), botSteer, reply("a1", "d1")];
    assert.equal(assistantTurnOrigin(messages, 5), "other");
  });

  it("is unknown when the trigger or its author has not loaded", () => {
    assert.equal(assistantTurnOrigin([reply("a1", "missing")], 0), "unknown");
    const synthetic = [{ id: "u1", role: "user", content: "x" } as Message, reply("a1", "u1")];
    assert.equal(assistantTurnOrigin(synthetic, 1), "unknown");
  });

  it("changes preview identity when the origin resolves", () => {
    const select = makeBotPreviewsSelector("assistant");
    const first = select({ bots: botsWith([{ id: "u1", role: "user", content: "x" } as Message, reply("a1", "u1")]) });
    const second = select({ bots: botsWith([from("u1", "user", "operator"), reply("a1", "u1")]) });
    assert.notEqual(second, first);
    assert.equal(second.vex.origin, "user");
  });
});
