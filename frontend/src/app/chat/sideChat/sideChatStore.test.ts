import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { Message } from "../messageTypes";
import { sessionDividers } from "../threads/sessionDividers";
import { useChatUiStore } from "../useChatUiStore";
import {
  endSide, handleSideChatEvent, isSideMessage, isSideTurn, laneKey, loadSide, noteTurnLane, startSide, useSideChats, type SideChat,
} from "./sideChatStore";
import { sideSessionsOf, sideTimeline } from "./sideTimeline";

// The draft store writes behind a timer; give it somewhere to write.
const saved = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => { saved.set(key, value); },
  removeItem: (key: string) => { saved.delete(key); },
} });

const BOT = "fixture-bot";
const USER = "fixture-user";
const side = (extra: Partial<SideChat> = {}): SideChat => ({
  session_id: "S1", bot_id: BOT, user_id: USER, status: "open", running: false, started_at: 100, ended_at: null, ...extra,
});
const bot = () => useSideChats.getState().byBot[BOT];
const answer = (body: unknown, status = 200) => async () => Response.json(body, { status });

beforeEach(() => {
  useSideChats.setState({ byBot: {}, sessions: {}, sideTurns: {}, sideMessages: {} });
  useChatUiStore.getState().setDraft(laneKey(BOT, "side"), "");
});

test("starting a side writes to it; ending it goes back to Main", async (t) => {
  t.mock.method(globalThis, "fetch", answer(side()));
  await startSide(BOT, USER);
  assert.equal(bot().target, "side");
  assert.equal(bot().side?.session_id, "S1");
  t.mock.method(globalThis, "fetch", answer(side({ status: "ended", ended_at: 200 })));
  await endSide(BOT, USER);
  assert.equal(bot().target, "main");
  assert.equal(bot().side, null);
});

test("a refused start or end changes nothing the user picked", async (t) => {
  t.mock.method(globalThis, "fetch", answer({ detail: "no" }, 409));
  await assert.rejects(startSide(BOT, USER), /no/);
  assert.equal(bot().target, "main");
  assert.equal(bot().starting, false);
  useSideChats.getState().applySide(BOT, USER, side());
  useSideChats.getState().setTarget(BOT, "side");
  await assert.rejects(endSide(BOT, USER), /no/);
  assert.equal(bot().target, "side");
  assert.ok(bot().side);
});

test("a side ended elsewhere leaves the composer on Side, never on Main", () => {
  useSideChats.getState().applySide(BOT, USER, side());
  useSideChats.getState().setTarget(BOT, "side");
  handleSideChatEvent({ bot_id: BOT, user_id: USER, side: side({ status: "ended", ended_at: 200 }) }, USER);
  assert.equal(bot().side, null);
  assert.equal(bot().target, "side");
});

test("/new ending it (side: null) closes the side and keeps its end for the timeline", () => {
  useSideChats.getState().applySide(BOT, USER, side());
  handleSideChatEvent({ bot_id: BOT, user_id: USER, side: null }, USER);
  assert.equal(bot().side, null);
  assert.equal(useSideChats.getState().sessions.S1.status, "ended");
  assert.ok(useSideChats.getState().sessions.S1.ended_at);
});

test("ending a side that is already gone is not an error", async (t) => {
  useSideChats.getState().applySide(BOT, USER, side());
  useSideChats.getState().setTarget(BOT, "side");
  t.mock.method(globalThis, "fetch", answer({ detail: "No open side chat" }, 404));
  await endSide(BOT, USER);
  assert.equal(bot().side, null);
  assert.equal(bot().target, "main");
});

test("a side opened elsewhere does not move the composer", () => {
  handleSideChatEvent({ bot_id: BOT, user_id: USER, side: side() }, USER);
  assert.ok(bot().side);
  assert.equal(bot().target, "main");
});

test("another user's event and an older side's end are ignored", () => {
  handleSideChatEvent({ bot_id: BOT, user_id: "someone-else", side: side() }, USER);
  assert.equal(bot(), undefined);
  useSideChats.getState().applySide(BOT, USER, side({ session_id: "S2" }));
  handleSideChatEvent({ bot_id: BOT, user_id: USER, side: side({ status: "ended", ended_at: 200 }) }, USER);
  assert.equal(bot().side?.session_id, "S2");
});

test("opening a chat whose side ended goes to Main only when nothing is unsent", async (t) => {
  t.mock.method(globalThis, "fetch", answer({ side: null, supported: true }));
  const targetAfterLoad = async () => {
    useSideChats.getState().applySide(BOT, USER, side());
    useSideChats.getState().setTarget(BOT, "side");
    await loadSide(BOT, USER);
    return bot().target;
  };
  assert.equal(await targetAfterLoad(), "main");
  useChatUiStore.getState().setDraft(laneKey(BOT, "side"), "unsent words");
  assert.equal(await targetAfterLoad(), "side");
});

test("a turn and its messages are Side's only by exact ids", () => {
  noteTurnLane({ turn_id: "main-turn", trigger_message_id: "m1", session_id: "M" });
  noteTurnLane({ lane: "side", turn_id: "side-turn", trigger_message_id: "s1", assistant_message_id: "s2", session_id: "S1" });
  assert.equal(isSideTurn("main-turn"), false);
  assert.equal(isSideTurn("side-turn"), true);
  const row = (id: string, extra: Partial<Message> = {}): Message => ({ id, role: "user", content: id, ...extra });
  assert.equal(isSideMessage(row("m1")), false);
  assert.equal(isSideMessage(row("s1")), true);
  assert.equal(isSideMessage(row("x", { role: "assistant", replyToMessageId: "s1" })), true);
  assert.equal(isSideMessage(row("x", { lane: "side" })), true);
});

const line = (id: string, at: number, extra: Partial<Message> = {}): Message =>
  ({ id, role: "user", content: id, timestamp: at, ...extra }) as Message;

test("start and end rows wrap the side and a running Main reply stays above the start", () => {
  const messages = [
    line("m1", 90), line("r1", 105, { role: "assistant", replyToMessageId: "m1" }),
    line("s1", 110), line("s2", 120, { role: "assistant", replyToMessageId: "s1" }), line("m2", 210),
  ];
  const sessions = [null, null, "S1", "S1", null];
  const out = sideTimeline(messages, sessions, [side({ status: "ended", ended_at: 200 })], { hasOlder: false, hasNewer: false });
  assert.deepEqual(out.before[2]?.map((m) => m.kind), ["start"]);
  assert.deepEqual(out.before[4]?.map((m) => m.kind), ["end"]);
  assert.equal(out.before[2]?.[0].mainReplyAt, undefined, "a reply that finished after the start isn't its starting point");
});

test("a reply watched live, stamped with its start, still counts as running until it finished", () => {
  const messages = [
    line("m0", 50), line("r0", 60, { role: "assistant", replyToMessageId: "m0" }),
    line("m1", 90), line("r1", 91, { role: "assistant", replyToMessageId: "m1", completedAt: 105 }),
  ];
  const out = sideTimeline(messages, messages.map(() => null), [side()], { hasOlder: false, hasNewer: false });
  assert.equal(out.after[0].mainReplyAt, 60);
});

test("a just opened side sits below the newest message, and not on a partial page", () => {
  const messages = [line("m1", 50), line("r1", 60, { role: "assistant", replyToMessageId: "m1" })];
  const at = (hasNewer: boolean) => sideTimeline(messages, [null, null], [side()], { hasOlder: false, hasNewer }).after;
  assert.deepEqual(at(false), [{ sessionId: "S1", kind: "start", mainReplyAt: 60 }]);
  assert.deepEqual(at(true), []);
});

test("an opened conversation marks only a side it has messages from", () => {
  const messages = [line("p1", 300), line("p2", 310, { role: "assistant", replyToMessageId: "p1" })];
  const ended = side({ status: "ended", ended_at: 200 });
  const rows = (sessions: (string | null)[]) => {
    const { before, after } = sideTimeline(messages, sessions, [ended], { hasOlder: false, hasNewer: false, inThread: true });
    return [...before.flatMap((markers) => markers ?? []), ...after].map((marker) => marker.kind);
  };
  assert.deepEqual(rows([null, null]), []);
  assert.deepEqual(rows(["S1", "S1"]), ["start", "end"]);
});

test("a reply with no stored session belongs to its prompt's chat", () => {
  const rows = [
    line("m1", 1, { sessionId: "M" }), line("mr", 2, { role: "assistant", replyToMessageId: "m1" }),
    line("s1", 3, { sessionId: "S1", lane: "side" }), line("sr", 4, { role: "assistant", replyToMessageId: "s1" }),
    line("m2", 5, { sessionId: "M" }),
  ];
  const sessions = sideSessionsOf(rows, { sessions: {}, sideMessages: {} }, () => undefined);
  assert.deepEqual(sessions, [null, null, "S1", "S1", null]);
  assert.deepEqual(sessionDividers(rows.map((message, index) => ({ key: message.id!, message, side: !!sessions[index] }))).starts, rows.map(() => null));
});

test("side rows never divide Main's own session", () => {
  const rows = [line("m1", 1, { sessionId: "M" }), line("s1", 2, { sessionId: "S1" }), line("m2", 3, { sessionId: "M" })];
  assert.deepEqual(sessionDividers(rows.map((message, index) => ({ key: message.id!, message, side: index === 1 }))).starts, [null, null, null]);
});
