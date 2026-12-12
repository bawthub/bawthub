import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "../messageTypes";
import { normalizeHistoryPayload } from "../history/normalize";
import { deduplicateMessages } from "../history/messageMerge";
import { sessionDividers } from "./sessionDividers";

const msg = (id: string, sessionId?: string, extra: Partial<Message> = {}): Message =>
  ({ id, role: "user", content: id, ...(sessionId ? { sessionId } : {}), ...extra });

test("a divider goes wherever adjacent rows change session, never at the first loaded row", () => {
  const rows = [msg("a1", "A"), msg("a2", "A"), msg("b1", "B"), msg("b2", "B"), msg("a3", "A")];
  assert.deepEqual(sessionDividers(rows), [null, null, "B", null, "A"]);
  assert.deepEqual(sessionDividers([msg("b1", "B"), msg("b2", "B")]), [null, null]);
});

test("a /new prompt stays above the divider, which goes before its reply", () => {
  const reset = msg("n", "B", { content: "/new" });
  const reply = msg("r", undefined, { role: "assistant", replyToMessageId: "n", content: "Session reset." });
  assert.deepEqual(sessionDividers([msg("a1", "A"), reset, reply, msg("b1", "B")]), [null, null, "B", null]);
  assert.deepEqual(sessionDividers([msg("a1", "A"), msg("x", "B", { content: "/newspaper" })]), [null, "B"]);
});

test("an unknown row breaks the comparison instead of guessing", () => {
  assert.deepEqual(sessionDividers([msg("a1", "A"), msg("x"), msg("b1", "B")]), [null, null, null]);
});

test("UI-only rows are skipped without breaking the comparison", () => {
  const notice = msg("n", undefined, { localNotice: true, role: "assistant" });
  const orientation = msg("o", undefined, { author: { entityType: "system", entityId: "setup-orientation" } as Message["author"] });
  assert.deepEqual(sessionDividers([msg("a1", "A"), notice, orientation, msg("b1", "B")]), [null, null, null, "B"]);
});

test("a reply without its own session uses its exact prompt's; live ids fill the gap", () => {
  const reply = msg("r", undefined, { role: "assistant", replyToMessageId: "b1" });
  assert.deepEqual(sessionDividers([msg("a1", "A"), msg("b1", "B"), reply, msg("a2", "A")]), [null, "B", null, "A"]);
  const live = (m: Message) => (m.id === "p" ? "B" : undefined);
  assert.deepEqual(sessionDividers([msg("a1", "A"), msg("p")], live), [null, "B"]);
});

test("history carries session_id and a merge without one never erases it", () => {
  const [row] = normalizeHistoryPayload([{ id: "h1", role: "user", content: "hi", timestamp: 1, session_id: "S" }]).messages;
  assert.equal(row.sessionId, "S");
  const [unknown] = normalizeHistoryPayload([{ id: "h2", role: "user", content: "hi", timestamp: 1, session_id: null }]).messages;
  assert.equal(unknown.sessionId, undefined);
  const merged = deduplicateMessages([row, { ...row, sessionId: undefined }]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].sessionId, "S");
  const learned = deduplicateMessages([{ ...row, sessionId: undefined }, row]);
  assert.equal(learned.length, 1);
  assert.equal(learned[0].sessionId, "S");
});
