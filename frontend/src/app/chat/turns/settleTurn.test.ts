import assert from "node:assert/strict";
import test from "node:test";

import { commitServerOriginatedTurn } from "../commitServerOriginatedTurn";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { useChatStore, type Message } from "../useChatStore";
import { applyTurnCompleteMetadata } from "./graftTurnCompleteMetadata";
import { adoptSavedReply, buildFailedTurnMessage, buildTurnFallbackMessage, findTurnReply, isStoppedTurn, provisionalReplyId, replyText, type TurnFallbackInput } from "./settleTurn";

const SERVER_ID = "aad4b004-0559-454a-8e1b-3722e929b300";
const REASONING = "Thinking about the request before any answer text.";

function input(messages: Message[], overrides: Partial<TurnFallbackInput> = {}): TurnFallbackInput {
  return {
    messages,
    turnId: "t1",
    serverId: SERVER_ID,
    replyToMessageId: "u1",
    partialText: "",
    partialReasoning: REASONING,
    stopped: true,
    now: () => "2026-10-22T12:00:00.000Z",
    ...overrides,
  };
}

test("isStoppedTurn reads live events and persisted turn logs alike", () => {
  assert.equal(isStoppedTurn({ status: "completed", end_reason: "aborted" }), true);
  assert.equal(isStoppedTurn({ status: "cancelled" }), true);
  assert.equal(isStoppedTurn({ status: "aborted", end_reason: "aborted" }), true);
  assert.equal(isStoppedTurn({ status: "completed", end_reason: "stop" }), false);
  assert.equal(isStoppedTurn({ status: "error", end_reason: "upstream_error" }), false);
});

test("a reasoning-only stop commits under the server assistant UUID, not a random id", () => {
  const row = buildTurnFallbackMessage(input([{ id: "u1", role: "user", content: "hi" }]));
  assert.equal(row?.id, SERVER_ID);
  assert.equal(row?.content, "");
  assert.equal(row?.reasoning, REASONING);
  assert.equal(row?.stopped, true);
  assert.equal(row?.replyToMessageId, "u1");
});

test("a repeated short reply to an earlier prompt is not this turn's copy", () => {
  const messages: Message[] = [
    { id: "u0", role: "user", content: "first" },
    { id: "a-old", role: "assistant", content: "Done.", replyToMessageId: "u0" },
    { id: "u1", role: "user", content: "second" },
  ];
  const turn = input(messages, { serverId: null, partialText: "Done.", partialReasoning: "", stopped: false });
  assert.equal(buildTurnFallbackMessage(turn)?.id, "t1-assistant");
  assert.equal(buildTurnFallbackMessage(turn)?.replyToMessageId, "u1");
});

test("onlyIfMissing leaves a complete copy alone and never shortens persisted text", () => {
  const complete: Message[] = [{ id: SERVER_ID, role: "assistant", content: "", reasoning: REASONING, stopped: true }];
  assert.equal(buildTurnFallbackMessage(input(complete), { onlyIfMissing: true }), null);
  const persisted: Message[] = [{ id: SERVER_ID, role: "assistant", content: "Full persisted answer" }];
  const graft = buildTurnFallbackMessage(
    input(persisted, { partialText: "Full", stopped: false }),
    { onlyIfMissing: true },
  );
  assert.equal(graft?.id, SERVER_ID);
  assert.equal(graft?.content, "Full persisted answer");
  assert.equal(graft?.reasoning, REASONING);
});

test("a second stopped turn on the same prompt never adopts the sibling's row", () => {
  const sibling: Message = {
    id: "srv-A", role: "assistant", content: "", reasoning: "A thoughts", stopped: true, replyToMessageId: "u1",
  };
  const messages: Message[] = [{ id: "u1", role: "user", content: "hi" }, sibling];
  const row = buildTurnFallbackMessage(input(messages, { serverId: "srv-B", partialReasoning: "B thoughts" }));
  assert.equal(row?.id, "srv-B");
  assert.equal(row?.reasoning, "B thoughts");
  const race = buildTurnFallbackMessage(
    input(messages, { serverId: "srv-B", partialReasoning: "B thoughts" }),
    { onlyIfMissing: true },
  );
  assert.equal(race?.id, "srv-B", "race path must not graft onto srv-A either");
});

test("the race path never shortens reasoning already on the copy (resumed turn holds only the tail)", () => {
  const full = "Full reasoning from the start of the lane, then the tail only";
  const persisted: Message[] = [{ id: SERVER_ID, role: "assistant", content: "", reasoning: full }];
  const graft = buildTurnFallbackMessage(input(persisted, { partialReasoning: "tail only" }), { onlyIfMissing: true });
  assert.equal(graft?.id, SERVER_ID);
  assert.equal(graft?.stopped, true);
  assert.equal(graft?.reasoning, full);
});

test("TASK-1267 regression: one stopped reasoning-only delivery turn renders ONE assistant row", () => {
  const botId = "test-task1267-live-split";
  useChatStore.setState({ bots: {}, turnCompletions: {} });
  const store = useChatStore.getState();
  store.setMessages(botId, [{ id: "u1", role: "user", content: "go", timestamp: 100 }]);
  store.setTurnMessageMapping(botId, "turn-delivery-1", "u1");
  store.mergePartialReasoning(botId, "u1", 0, REASONING);

  const event: TurnCompleteEvent = {
    _type: "turn_complete",
    turn_id: "turn-delivery-1",
    bot_id: botId,
    user_id: "operator",
    status: "completed",
    end_reason: "aborted",
    assistant_message_id: SERVER_ID,
    ts: 142,
  };
  // The same sequence the app runs: server-originated commit, metadata graft,
  // then useTurnComplete's Stop commit and its persistence-race fallback.
  commitServerOriginatedTurn(event, "u1");
  applyTurnCompleteMetadata(event);
  const live = () => input(useChatStore.getState().getBotState(botId).messages);
  const aborted = buildTurnFallbackMessage(live());
  if (aborted) store.upsertMessage(botId, aborted);
  const race = buildTurnFallbackMessage(live(), { onlyIfMissing: true });
  if (race) store.upsertMessage(botId, race);

  const assistants = useChatStore.getState().getBotState(botId).messages.filter((m) => m.role === "assistant");
  assert.equal(assistants.length, 1, JSON.stringify(assistants));
  assert.equal(assistants[0].id, SERVER_ID);
  assert.equal(assistants[0].reasoning, REASONING);
  assert.equal(assistants[0].stopped, true);
});

test("a recovered failure shows the reply history saved, not the generic note", () => {
  const generic = { id: "a1", role: "assistant" as const, content: "⚠️ Turn failed. Resend.", reasoning: "thinking" };
  const other = { id: "a0", role: "assistant" as const, content: "earlier" };
  const saved = [{ id: "a1", role: "assistant" as const, content: "⚠️ **Model not answering** — start it." }];
  assert.deepEqual(adoptSavedReply([other, generic], saved, "a1"), [other, { ...generic, content: saved[0].content }]);
  assert.deepEqual(adoptSavedReply([generic], [], "a1"), [generic], "nothing saved yet keeps the note");
  assert.deepEqual(adoptSavedReply([generic], saved, null), [generic]);
});

test("a turn the server lost track of says so in plain words, never its internal reason", () => {
  const note = (errorText?: string) =>
    buildFailedTurnMessage(input([], { partialReasoning: "" }), { errorText }).content;
  const advice = `If the bot doesn't start again by itself, say "continue".`;
  for (const code of ["recovery_aggregate_unavailable.", "owner lost before history binding."]) {
    assert.equal(note(`Incomplete turn recovery: ${code}`), `⚠️ This reply was cut off before it finished. ${advice}`);
  }
  assert.equal(note("The provider timed out."), `⚠️ Turn failed — The provider timed out. ${advice}`, "one full stop");
  assert.equal(note(), `⚠️ Turn failed. ${advice}`);
});

// TASK-3973: the failed-turn commit searched the whole chat by opening words,
// so a failed "Let me check." replaced an older reply that began the same way.
test("a failed turn never replaces an older reply with the same opening", () => {
  const messages: Message[] = [
    { id: "u0", role: "user", content: "first" },
    { id: "a0", role: "assistant", content: "Let me check.", replyToMessageId: "u0", timestamp: 1 },
    { id: "u1", role: "user", content: "second" },
  ];
  const row = buildFailedTurnMessage(
    input(messages, { partialText: "Let me check.", partialReasoning: "" }), { errorText: "timed out" });
  assert.equal(row.id, SERVER_ID);
  assert.equal(row.replyToMessageId, "u1");
  assert.match(row.content, /^Let me check\.\n\n⚠️ Turn failed — timed out\./);
  const unnamed = buildFailedTurnMessage(
    input(messages, { serverId: null, partialText: "Let me check.", partialReasoning: "" }), {});
  assert.equal(unnamed.id, "t1-assistant");
});

test("a failed or stopped retry never writes over the stopped attempt it shares a prompt and opening with", () => {
  const first: Message = { id: "a-old", role: "assistant", content: "Let me check.", replyToMessageId: "u1", stopped: true };
  const messages: Message[] = [{ id: "u1", role: "user", content: "go" }, first];
  const retry = { partialText: "Let me check.", partialReasoning: "" };
  for (const [serverId, own] of [["a-new", "a-new"], [null, "t1-assistant"]] as const) {
    assert.equal(buildFailedTurnMessage(input(messages, { ...retry, serverId }), {}).id, own);
    assert.equal(buildTurnFallbackMessage(input(messages, { ...retry, serverId }))?.id, own);
  }
});

test("a failed turn updates its own row and prefers the server's text", () => {
  const messages: Message[] = [
    { id: "u1", role: "user", content: "hi" },
    { id: "t1-assistant", role: "assistant", content: "Let me check.", replyToMessageId: "u1", timestamp: 5, reasoning: "a longer thought" },
  ];
  const row = buildFailedTurnMessage(
    input(messages, { partialText: "Let me check.", partialReasoning: "short" }), { responseText: "It broke." });
  assert.deepEqual(row, { id: "t1-assistant", role: "assistant", content: "It broke.",
    timestamp: 5, replyToMessageId: "u1", reasoning: "a longer thought" });
});

const user = (id: string): Message => ({ id, role: "user", content: id });
const reply = (id: string, extra: Partial<Message> = {}): Message => ({ id, role: "assistant", content: id, ...extra });

test("findTurnReply: the reply's own id, then the turn's provisional row, then the prompt", () => {
  const provisional = provisionalReplyId("t1");
  const rows = [user("u1"), reply("anchored", { replyToMessageId: "u1" }), reply(provisional), reply("srv")];
  const keys = { turnId: "t1", assistantId: "srv", promptId: "u1" };
  assert.equal(findTurnReply(rows, keys)?.id, "srv");
  assert.equal(findTurnReply(rows.slice(0, 3), keys)?.id, provisional);
  assert.equal(findTurnReply(rows.slice(0, 2), keys), undefined, "a known id never settles for a sibling's row");
  assert.equal(findTurnReply(rows.slice(0, 2), { ...keys, assistantId: null })?.id, "anchored");
});

test("findTurnReply: an unlinked legacy reply is found next to its prompt, never across another", () => {
  const rows = [reply("a0"), user("u1"), reply("a1"), user("u2"), reply("a2")];
  assert.equal(findTurnReply(rows, { promptId: "u1" })?.id, "a1");
  assert.equal(findTurnReply(rows, { promptId: "u2" })?.id, "a2");
  assert.equal(findTurnReply(rows.slice(0, 2), { promptId: "u1" }), undefined);
  assert.equal(findTurnReply(rows, { promptId: "missing" }), undefined);
  assert.equal(findTurnReply(rows, {}), undefined);
});

test("replyText: the final text wins; otherwise a partial only extends what is committed", () => {
  assert.equal(replyText({ final: "Final.", committed: "Something else", partial: "Fin" }), "Final.");
  assert.equal(replyText({ final: " ", committed: "The whole", partial: "The whole reply" }), "The whole reply");
  assert.equal(replyText({ committed: "The whole reply", partial: "The whole" }), "The whole reply");
  assert.equal(replyText({ committed: "Saved", partial: "A longer, different text" }), "Saved");
  assert.equal(replyText({ committed: "", partial: "Live" }), "Live");
  assert.equal(replyText({}), "");
});

test("TASK-4791: a failure note made here is the app's only when the bot gave nothing", () => {
  const author = (overrides: Partial<TurnFallbackInput>, responseText?: string) =>
    buildFailedTurnMessage(input([], { partialReasoning: "", ...overrides }), { responseText }).author?.displayName;
  assert.equal(author({}), "BawtHub");
  assert.equal(author({ partialText: "Half an answer" }), undefined);
  assert.equal(author({ partialReasoning: "hm" }), undefined);
  assert.equal(author({}, "text the server names the author of"), undefined);
});
