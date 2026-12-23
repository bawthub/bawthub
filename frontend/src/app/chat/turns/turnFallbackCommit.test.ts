import assert from "node:assert/strict";
import test from "node:test";

import { commitServerOriginatedTurn } from "../commitServerOriginatedTurn";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { useChatStore, type Message } from "../useChatStore";
import { applyTurnCompleteMetadata } from "./graftTurnCompleteMetadata";
import { adoptSavedReply, buildTurnFallbackMessage, findTurnAssistantCopy, isStoppedTurn, type TurnFallbackInput } from "./turnFallbackCommit";

const SERVER_ID = "aad4b004-0559-454a-8e1b-3722e929b300";
const REASONING = "Thinking about the request before any answer text.";

let minted = 0;
function input(messages: Message[], overrides: Partial<TurnFallbackInput> = {}): TurnFallbackInput {
  return {
    messages,
    serverId: SERVER_ID,
    replyToMessageId: "u1",
    partialText: "",
    partialReasoning: REASONING,
    stopped: true,
    makeId: () => `minted-${++minted}`,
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

test("without a server UUID, a reasoning-only copy is found by its reply anchor", () => {
  const messages: Message[] = [
    { id: "u1", role: "user", content: "hi" },
    { id: "local-a", role: "assistant", content: "", reasoning: REASONING, replyToMessageId: "u1" },
  ];
  assert.equal(findTurnAssistantCopy(input(messages, { serverId: null }))?.id, "local-a");
  assert.equal(buildTurnFallbackMessage(input(messages, { serverId: null }))?.id, "local-a");
  // An answered reply to the same prompt is not this turn's reasoning-only copy.
  const answered: Message[] = [messages[0], { id: "a-old", role: "assistant", content: "earlier", replyToMessageId: "u1" }];
  assert.equal(findTurnAssistantCopy(input(answered, { serverId: null })), undefined);
});

test("a repeated short reply to an earlier prompt is not this turn's copy", () => {
  const messages: Message[] = [
    { id: "u0", role: "user", content: "first" },
    { id: "a-old", role: "assistant", content: "Done.", replyToMessageId: "u0" },
    { id: "u1", role: "user", content: "second" },
  ];
  const turn = input(messages, { serverId: null, partialText: "Done.", partialReasoning: "", stopped: false, makeId: () => "fresh" });
  assert.equal(findTurnAssistantCopy(turn), undefined);
  assert.equal(buildTurnFallbackMessage(turn)?.id, "fresh");
  assert.equal(buildTurnFallbackMessage(turn)?.replyToMessageId, "u1");
  // A copy that is this turn's reply still matches.
  const own: Message[] = [...messages, { id: "a-new", role: "assistant", content: "Done.", replyToMessageId: "u1" }];
  assert.equal(findTurnAssistantCopy(input(own, { serverId: null, partialText: "Done." }))?.id, "a-new");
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
  assert.equal(minted, 0, "no commit path may mint a random id when the server UUID is known");
});

test("a recovered failure shows the reply history saved, not the generic note", () => {
  const generic = { id: "a1", role: "assistant" as const, content: "⚠️ Turn failed. Resend.", reasoning: "thinking" };
  const other = { id: "a0", role: "assistant" as const, content: "earlier" };
  const saved = [{ id: "a1", role: "assistant" as const, content: "⚠️ **Model not answering** — start it." }];
  assert.deepEqual(adoptSavedReply([other, generic], saved, "a1"), [other, { ...generic, content: saved[0].content }]);
  assert.deepEqual(adoptSavedReply([generic], [], "a1"), [generic], "nothing saved yet keeps the note");
  assert.deepEqual(adoptSavedReply([generic], saved, null), [generic]);
});
