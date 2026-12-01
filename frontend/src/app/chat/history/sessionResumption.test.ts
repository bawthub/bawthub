import assert from "node:assert/strict";
import test from "node:test";
import { normalizeHistoryPayload } from "./normalize";
import { deduplicateMessages } from "./messageMerge";
import type { Message } from "../messageTypes";

export const receipt = {
  turn_id: "turn-resume", session_id: "session-a", previous_session_id: "session-b",
  accepted_at: 1_793_550_000, session_started_at: 1_793_000_000, title: "Earlier investigation",
};
export const normalizedReceipt = {
  turnId: receipt.turn_id, sessionId: receipt.session_id, previousSessionId: receipt.previous_session_id,
  acceptedAt: receipt.accepted_at, sessionStartedAt: receipt.session_started_at, title: receipt.title,
};
const resumed = { id: "prompt-resume", role: "user", content: "Continue", timestamp: 100, session_resumption: receipt };
const boundary = (message: Message) => (message as Message & { sessionResumption?: unknown }).sessionResumption;

test("a persisted accepted resumption survives reload, thread-only history and either pagination direction", () => {
  for (const direction of ["older", "newer"] as const) {
    for (const payload of [[resumed], { messages: [resumed], has_more: true, has_newer: false }]) {
      assert.deepEqual(boundary(normalizeHistoryPayload(payload, direction).messages[0]), normalizedReceipt);
    }
  }
});

test("navigation, membership changes, rejected sends and repeated same-session prompts do not manufacture boundaries", () => {
  const messages = normalizeHistoryPayload([
    { id: "older-a", role: "user", content: "A", session_id: "session-a", timestamp: 1 },
    { id: "newer-b", role: "user", content: "B", session_id: "session-b", timestamp: 2 },
    { ...resumed, session_resumption: undefined, status: "error" },
    { id: "next-a", role: "user", content: "Continue", session_id: "session-a", timestamp: 101 },
  ]).messages;
  assert.ok(messages.every((message) => boundary(message) == null));
});

test("only exact user identities inherit or clear accepted-boundary metadata during history merges", () => {
  const live = { id: "prompt-resume", role: "user", content: "Continue", sessionResumption: normalizedReceipt } as Message;
  const history = normalizeHistoryPayload([resumed]).messages[0];
  assert.deepEqual(boundary(deduplicateMessages([{ ...history, sessionResumption: undefined } as Message, history])[0]), normalizedReceipt);
  assert.equal(boundary(deduplicateMessages([live, { ...live, sessionResumption: null } as Message])[0]), null);
  const fingerprintOnly = deduplicateMessages([
    { ...live, id: "local-old", timestamp: 100 },
    { id: "different-prompt", role: "user", content: "Continue", timestamp: 101 },
  ]);
  assert.equal(fingerprintOnly.length, 1);
  assert.equal(boundary(fingerprintOnly[0]), undefined);
});

test("assistant rows and malformed receipts fail closed without inventing a time or a transition", () => {
  const invalid = [null, {}, { ...receipt, previous_session_id: receipt.session_id },
    { ...receipt, accepted_at: null }, { ...receipt, accepted_at: Number.NaN },
    { ...receipt, accepted_at: -1 }, { ...receipt, accepted_at: 1e100 }, { ...receipt, turn_id: "" }];
  for (const session_resumption of invalid) {
    assert.equal(boundary(normalizeHistoryPayload([{ ...resumed, session_resumption }]).messages[0]), null);
  }
  assert.equal(boundary(normalizeHistoryPayload([{ ...resumed, role: "assistant" }]).messages[0]), null);
});
