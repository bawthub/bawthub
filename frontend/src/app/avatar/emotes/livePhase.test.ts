import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { __resetLivePhaseForTests, liveTurnEmote, noteLiveTurnEvent } from "./livePhase";

const ev = (_type: string, extra: Record<string, unknown> = {}) => ({ _type, bot_id: "b", turn_id: "t1", ...extra });

beforeEach(() => __resetLivePhaseForTests());

test("a server turn thinks, works while a tool runs, then writes", () => {
  noteLiveTurnEvent(ev("turn_start"), 0);
  assert.equal(liveTurnEmote("b", true, 1), "thinking");
  noteLiveTurnEvent(ev("tool_event", { event: "tool_start", call_id: "c1" }), 2);
  assert.equal(liveTurnEmote("b", true, 3), "working");
  noteLiveTurnEvent(ev("tool_event", { event: "tool_end", call_id: "c1" }), 4);
  assert.equal(liveTurnEmote("b", true, 5), "thinking");
  noteLiveTurnEvent(ev("text_delta"), 6);
  assert.equal(liveTurnEmote("b", true, 7), null);
  noteLiveTurnEvent(ev("reasoning_delta"), 8);
  assert.equal(liveTurnEmote("b", true, 9), "thinking");
  noteLiveTurnEvent(ev("turn_complete"), 10);
  assert.equal(liveTurnEmote("b", false, 11), null);
});

test("an idle bot or another bot shows nothing", () => {
  noteLiveTurnEvent(ev("turn_start"), 0);
  assert.equal(liveTurnEmote("other", false, 1), null);
  assert.equal(liveTurnEmote("b", false, 1), null);
  assert.equal(liveTurnEmote(null, true, 1), null);
});

test("a busy bot whose turn began before the page loaded thinks", () => {
  assert.equal(liveTurnEmote("b", true, 0), "thinking");
});

test("a stale turn is dropped, leaving only the busy signal", () => {
  noteLiveTurnEvent(ev("tool_event", { event: "tool_start", call_id: "c1" }), 0);
  assert.equal(liveTurnEmote("b", true, 16 * 60_000), "thinking");
});

test("a finished turn shows nothing while the bot stays busy (reading aloud)", () => {
  noteLiveTurnEvent(ev("turn_start"), 0);
  noteLiveTurnEvent(ev("turn_complete"), 1);
  assert.equal(liveTurnEmote("b", true, 2), null);
  noteLiveTurnEvent(ev("turn_start", { turn_id: "t2" }), 3);
  assert.equal(liveTurnEmote("b", true, 4), "thinking");
});
