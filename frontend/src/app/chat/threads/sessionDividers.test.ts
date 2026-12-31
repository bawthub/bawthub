import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "../messageTypes";
import { normalizeHistoryPayload } from "../history/normalize";
import { deduplicateMessages } from "../history/messageMerge";
import { sessionDividers, type DividerDecisions, type DividerRow } from "./sessionDividers";

const rowsOf = (messages: Message[], extra: Partial<DividerRow> = {}): DividerRow[] => messages.map((message) => ({ key: message.id!, message, ...extra }));
const dividers = (messages: Message[], live?: (m: Message) => string | undefined) => sessionDividers(rowsOf(messages), live).starts;

/** One open chat: each call is a repaint that remembers the ones before it. */
function openChat() {
  const drawn: DividerDecisions = new Map();
  return (messages: Message[], held: Message[] = [], outOfSight = false) => {
    const { starts, decisions, waiting } = sessionDividers([...rowsOf(messages), ...rowsOf(held, { held: true })], undefined, drawn);
    for (const [key, decision] of decisions) drawn.set(key, decision);
    if (outOfSight) for (const group of waiting) for (const [key, decision] of group) drawn.set(key, decision);
    return starts.slice(0, messages.length);
  };
}

const msg = (id: string, sessionId?: string, extra: Partial<Message> = {}): Message =>
  ({ id, role: "user", content: id, ...(sessionId ? { sessionId } : {}), ...extra });

test("a divider goes wherever adjacent rows change session, never at the first loaded row", () => {
  const rows = [msg("a1", "A"), msg("a2", "A"), msg("b1", "B"), msg("b2", "B"), msg("a3", "A")];
  assert.deepEqual(dividers(rows), [null, null, "B", null, "A"]);
  assert.deepEqual(dividers([msg("b1", "B"), msg("b2", "B")]), [null, null]);
});

test("a /new prompt stays above the divider, which goes before its reply", () => {
  const reset = msg("n", "B", { content: "/new" });
  const reply = msg("r", undefined, { role: "assistant", replyToMessageId: "n", content: "Session reset." });
  assert.deepEqual(dividers([msg("a1", "A"), reset, reply, msg("b1", "B")]), [null, null, "B", null]);
  assert.deepEqual(dividers([msg("a1", "A"), msg("x", "B", { content: "/newspaper" })]), [null, "B"]);
});

test("a row whose session isn't known is skipped, never divided", () => {
  assert.deepEqual(dividers([msg("a1", "A"), msg("x"), msg("b1", "B")]), [null, null, "B"]);
  assert.deepEqual(dividers([msg("a1", "A"), msg("x"), msg("a2", "A")]), [null, null, null]);
});

test("TASK-4951: a message drawn before its session is known gains its divider only out of sight", () => {
  const paint = openChat();
  const reply = msg("r", undefined, { role: "assistant", replyToMessageId: "q" });
  assert.deepEqual(paint([msg("a1", "A"), msg("q")]), [null, null]);
  assert.deepEqual(paint([msg("a1", "A"), msg("q", "B")]), [null, null]);
  assert.deepEqual(paint([msg("a1", "A"), msg("q", "B"), reply]), [null, null, null]);
  assert.deepEqual(paint([msg("a1", "A"), msg("q", "B"), { ...reply, sessionId: "B" }, msg("c1", "C")]), [null, null, null, "C"]);
  // Scrolled out of sight, the divider goes in and stays, with nothing on the reply.
  const settled = [msg("a1", "A"), msg("q", "B"), { ...reply, sessionId: "B" }];
  paint(settled, [], true);
  assert.deepEqual(paint(settled), [null, "B", null]);
  // Opened again, it shows where the conversation really changed.
  assert.deepEqual(openChat()([msg("a1", "A"), msg("q", "B"), reply]), [null, "B", null]);
});

test("TASK-4951: a reply that names its session first keeps its question on its side of the divider", () => {
  const reply = msg("r", "B", { role: "assistant", replyToMessageId: "q" });
  assert.deepEqual(dividers([msg("a1", "A"), msg("q"), reply]), [null, "B", null]);
  assert.deepEqual(dividers([msg("a1", "A"), msg("n", undefined, { content: "/new" }), { ...reply, replyToMessageId: "n" }]), [null, null, "B"]);
});

test("a message that waited below the list joins it without a divider, even with a known session", () => {
  const paint = openChat();
  assert.deepEqual(paint([msg("a1", "A")], [msg("q", "B")]), [null]);
  assert.deepEqual(paint([msg("a1", "A"), msg("q", "B"), msg("b2", "B")]), [null, null, null]);
});

test("a drawn divider stays when the unknown row above it turns out to be in the same session", () => {
  const paint = openChat();
  assert.deepEqual(paint([msg("a1", "A"), msg("x"), msg("b1", "B")]), [null, null, "B"]);
  assert.deepEqual(paint([msg("a1", "A"), msg("x", "B"), msg("b1", "B")]), [null, null, "B"]);
});

test("TASK-4951: out of sight, every divider a late session made wrong ends up as in a chat opened afresh", () => {
  const cases: [Message[], string][] = [
    [[msg("a1", "A"), msg("x"), msg("b1", "B"), msg("b2", "B")], "B"],
    [[msg("a1", "A"), msg("x"), msg("a2", "A")], "B"],
    [[msg("a1", "A"), msg("x"), msg("b1", "B")], "A"],
    [[msg("x"), msg("b1", "B")], "A"],
    [[msg("a1", "A"), msg("x"), msg("y"), msg("b1", "B"), msg("a2", "A")], "B"],
  ];
  for (const [before, session] of cases) {
    const paint = openChat();
    const drawn = paint(before);
    const after = before.map((m) => (m.sessionId ? m : { ...m, sessionId: session }));
    assert.deepEqual(paint(after, [], true), drawn);
    assert.deepEqual(paint(after), dividers(after));
  }
});

test("a divider and the one it replaces wait as one group; an unrelated late row waits on its own", () => {
  const before = [msg("a1", "A"), msg("x"), msg("b1", "B"), msg("y")];
  const { decisions } = sessionDividers(rowsOf(before));
  const after = [msg("a1", "A"), msg("x", "B"), msg("b1", "B"), msg("y", "C")];
  const { waiting } = sessionDividers(rowsOf(after), undefined, decisions);
  assert.deepEqual(waiting.map((group) => [...group.keys()]), [["x", "b1"], ["y"]]);
});

test("a /new reply has its divider from the start, before its session is known", () => {
  const paint = openChat();
  const reply = msg("r", undefined, { role: "assistant", replyToMessageId: "n" });
  assert.deepEqual(paint([msg("a1", "A"), msg("n", undefined, { content: "/new" }), reply]), [null, null, ""]);
  assert.deepEqual(paint([msg("a1", "A"), msg("n", "B", { content: "/new" }), reply]), [null, null, "B"]);
});

test("loading older messages decides the row they land above", () => {
  const paint = openChat();
  assert.deepEqual(paint([msg("b1", "B"), msg("b2", "B")]), [null, null]);
  assert.deepEqual(paint([msg("a1", "A"), msg("b1", "B"), msg("b2", "B")]), [null, "B", null]);
});

test("UI-only rows are skipped without breaking the comparison", () => {
  const notice = msg("n", undefined, { localNotice: true, role: "assistant" });
  const orientation = msg("o", undefined, { author: { entityType: "system", entityId: "setup-orientation" } as Message["author"] });
  assert.deepEqual(dividers([msg("a1", "A"), notice, orientation, msg("b1", "B")]), [null, null, null, "B"]);
});

test("a reply without its own session uses its exact prompt's; live ids fill the gap", () => {
  const reply = msg("r", undefined, { role: "assistant", replyToMessageId: "b1" });
  assert.deepEqual(dividers([msg("a1", "A"), msg("b1", "B"), reply, msg("a2", "A")]), [null, "B", null, "A"]);
  const live = (m: Message) => (m.id === "p" ? "B" : undefined);
  assert.deepEqual(dividers([msg("a1", "A"), msg("p")], live), [null, "B"]);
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
