import assert from "node:assert/strict";
import test from "node:test";

import {
  CAFE, EMPTY_CAMPUS, applyEvent, applySnapshot, botBadges, displayPlace, housePlace, parseCampusEvent,
  runtimePlace, setTurnActive, snapshotHandoff,
  type BotLocationChanged, type CampusBot, type CampusSnapshot, type CampusState, type HouseStateChanged,
} from "./campusModel";

const MANSION = { runtime: "claude-code-bridge" };

function bot(id: string, route: CampusBot["route"], extra: Partial<CampusBot> = {}): CampusBot {
  return { bot_id: id, assigned: route.house ?? null, pinned: false, route, active: null, ...extra };
}

function snapshot(seq: number, bots: CampusBot[] = [bot("a", MANSION)]): CampusSnapshot {
  return {
    seq, ts: "t", pool_configured: true, bots,
    houses: [
      { id: "h1", harness: "claude-code", state: "up", configured: true, tenants: [], preview_host: null },
      { id: "h2", harness: null, state: "down", configured: true, tenants: [], preview_host: null },
    ],
  };
}

let n = 0;
function moveEvent(seq: number, botId: string, to: BotLocationChanged["to"], reason = "move_in", kind: BotLocationChanged["kind"] = "assignment"): BotLocationChanged {
  n += 1;
  return { _type: "bot_location_changed", event_id: `e${n}`, seq, ts: "t", bot_id: botId, kind, from: null, to, reason };
}

function loaded(seq = 10, bots?: CampusBot[]): CampusState {
  return applySnapshot(EMPTY_CAMPUS, snapshot(seq, bots));
}

test("an in-order live move animates from the mansion to the house", () => {
  const r = applyEvent(loaded(), moveEvent(11, "a", { runtime: "house", house: "h1" }), true);
  assert.equal(r.gap, false);
  assert.deepEqual(r.moves, [{ bot_id: "a", from: runtimePlace("claude-code-bridge"), to: housePlace("h1"), reason: "move_in" }]);
  assert.equal(r.state.bots.a.assigned, "h1");
  assert.deepEqual(r.state.houses.h1.tenants, ["a"]);
});

test("events at or below the snapshot seq and duplicates are dropped", () => {
  const state = loaded(10);
  assert.equal(applyEvent(state, moveEvent(10, "a", { runtime: "house", house: "h1" }), true).ignored, true);
  const e = moveEvent(11, "a", { runtime: "house", house: "h1" });
  const first = applyEvent(state, e, true);
  const again = applyEvent(first.state, e, true);
  assert.equal(again.ignored, true);
  assert.deepEqual(again.moves, []);
});

test("a seq gap applies the frame, flags a refetch and does not animate", () => {
  const r = applyEvent(loaded(10), moveEvent(13, "a", { runtime: "house", house: "h1" }), true);
  assert.equal(r.gap, true);
  assert.deepEqual(r.moves, []);
  assert.equal(r.state.seq, 13);
});

test("a pin-only change never animates", () => {
  const state = applyEvent(loaded(), moveEvent(11, "a", { runtime: "house", house: "h1" }), true).state;
  const r = applyEvent(state, moveEvent(12, "a", { runtime: "house", house: "h1", pinned: true }, "pinned_change"), true);
  assert.deepEqual(r.moves, []);
  assert.equal(botBadges(r.state.bots.a, r.state.liveActive.a).pinned, true);
});

test("animate=false (hidden tab, catch-up) changes state silently", () => {
  const r = applyEvent(loaded(), moveEvent(11, "a", { runtime: "house", house: "h1" }), false);
  assert.deepEqual(r.moves, []);
  assert.equal(displayPlace(r.state.bots.a), housePlace("h1"));
});

test("to: null removes a deleted bot and its tenancy", () => {
  const housed = applyEvent(loaded(), moveEvent(11, "a", { runtime: "house", house: "h1" }), true).state;
  const r = applyEvent(housed, moveEvent(12, "a", null, "move_out"), true);
  assert.equal(r.state.bots.a, undefined);
  assert.deepEqual(r.state.houses.h1.tenants, []);
});

test("a move during a running turn to a house not yet confirmed live keeps the avatar in place with a next badge", () => {
  const busy = setTurnActive(loaded(), "a", true, true);
  assert.deepEqual(busy.moves, []);
  const moved = applyEvent(busy.state, moveEvent(11, "a", { runtime: "house", house: "h1", house_live: null }), true);
  assert.deepEqual(moved.moves, [], "no teleport while the turn runs");
  const b = moved.state.bots.a;
  assert.equal(displayPlace(b, moved.state.liveActive.a), runtimePlace("claude-code-bridge"));
  assert.equal(botBadges(b, moved.state.liveActive.a).next, housePlace("h1"));
  // Turn ends: now it walks to the house.
  const done = setTurnActive(moved.state, "a", false, true);
  assert.deepEqual(done.moves, [{ bot_id: "a", from: runtimePlace("claude-code-bridge"), to: housePlace("h1"), reason: "next_turn" }]);
});

test("assigned to a live house with the turn still elsewhere draws it there as moving in", () => {
  const s = loaded(10, [bot("a", { runtime: "house", house: "h1", house_live: true }, { active: MANSION })]);
  assert.equal(displayPlace(s.bots.a, s.liveActive.a), housePlace("h1"));
  const b = botBadges(s.bots.a, s.liveActive.a);
  assert.equal(b.movingIn, true);
  assert.equal(b.next, null);
  // The backend omits house_live for a live house; that still counts as live.
  const omitted = loaded(10, [bot("a", { runtime: "house", house: "h1" }, { active: MANSION })]);
  assert.equal(displayPlace(omitted.bots.a, omitted.liveActive.a), housePlace("h1"));
  // Running in the house itself: no badge.
  const home = loaded(10, [bot("a", { runtime: "house", house: "h1", house_live: true }, { active: { runtime: "house", house: "h1" } })]);
  assert.equal(botBadges(home.bots.a, home.liveActive.a).movingIn, false);
});

test("a route frame (house down fallback) keeps the assigned house", () => {
  const housed = applyEvent(loaded(), moveEvent(11, "a", { runtime: "house", house: "h1" }), true).state;
  const r = applyEvent(housed, moveEvent(12, "a", { runtime: "claude-code-bridge", house: "h1", house_live: false }, "house_down_fallback", "route"), true);
  assert.equal(r.state.bots.a.assigned, "h1");
  assert.equal(r.moves[0]?.to, runtimePlace("claude-code-bridge"));
  assert.equal(botBadges(r.state.bots.a).fallbackFrom, "h1");
});

test("a snapshot older than applied events never rolls them back", () => {
  const live = applyEvent(loaded(10), moveEvent(11, "a", { runtime: "house", house: "h1" }), true).state;
  // A refetch returns seq 10 (raced the publish): the h1 move must survive.
  const after = applySnapshot(live, snapshot(10));
  assert.equal(after.seq, 11);
  assert.equal(displayPlace(after.bots.a), housePlace("h1"));
});

test("frames buffered during the snapshot load are re-applied on top of it", () => {
  const buffered = [
    moveEvent(9, "a", { runtime: "app" }),
    moveEvent(12, "a", { runtime: "app" }),
  ];
  const s = applySnapshot(EMPTY_CAMPUS, snapshot(10), buffered);
  assert.equal(s.seq, 12);
  assert.equal(displayPlace(s.bots.a), CAFE);
  // The replayed frame is now a duplicate.
  assert.equal(applyEvent(s, buffered[1], true).ignored, true);
});

test("a frame with a lower per-bot version than held is stale but consumes its seq", () => {
  const state = loaded(10, [bot("a", MANSION, { version: 5 })]);
  const stale = applyEvent(state, { ...moveEvent(11, "a", { runtime: "house", house: "h1" }), version: 4 }, true);
  assert.equal(stale.state.seq, 11);
  assert.deepEqual(stale.moves, []);
  assert.equal(displayPlace(stale.state.bots.a), runtimePlace("claude-code-bridge"));
  const fresh = applyEvent(stale.state, { ...moveEvent(12, "a", { runtime: "house", house: "h1" }), version: 6 }, true);
  assert.equal(fresh.state.bots.a.version, 6);
  assert.equal(fresh.moves.length, 1);
  // Unversioned frames still apply and keep the held version.
  const plain = applyEvent(fresh.state, moveEvent(13, "a", MANSION, "move_out"), true);
  assert.equal(plain.state.bots.a.version, 6);
  assert.equal(displayPlace(plain.state.bots.a), runtimePlace("claude-code-bridge"));
});

test("a buffered frame older than the snapshot's bot version is dropped on handoff", () => {
  const buffered = [{ ...moveEvent(12, "a", { runtime: "app" }), version: 2 }];
  const s = applySnapshot(EMPTY_CAMPUS, snapshot(10, [bot("a", MANSION, { version: 3 })]), buffered);
  assert.equal(displayPlace(s.bots.a), runtimePlace("claude-code-bridge"));
  assert.equal(s.seq, 12);
});

test("an equal-version assignment can't undo a same-version route fallback", () => {
  const state = loaded(10, [bot("a", { runtime: "house", house: "h1" }, { version: 5 })]);
  const down = applyEvent(state, {
    ...moveEvent(11, "a", { runtime: "claude-code-bridge", house: "h1", house_live: false }, "house_down_fallback", "route"), version: 5,
  }, true);
  assert.equal(down.moves.length, 1, "route at the held version applies");
  const late = applyEvent(down.state, { ...moveEvent(12, "a", { runtime: "house", house: "h1" }), version: 5 }, true);
  assert.deepEqual(late.moves, []);
  assert.equal(displayPlace(late.state.bots.a), runtimePlace("claude-code-bridge"));
  assert.equal(late.state.seq, 12);
});

test("a hole between the snapshot and buffered frames is reported", () => {
  const ok = snapshotHandoff(EMPTY_CAMPUS, snapshot(10), [moveEvent(11, "a", { runtime: "app" }), moveEvent(12, "a", MANSION)]);
  assert.equal(ok.gap, false);
  const holed = snapshotHandoff(EMPTY_CAMPUS, snapshot(10), [moveEvent(12, "a", { runtime: "app" })]);
  assert.equal(holed.gap, true);
  assert.equal(holed.state.seq, 12);
});

test("turn edges (house not yet confirmed live) seen during the fetch replay in order with the buffered frames", () => {
  const toH1 = moveEvent(11, "a", { runtime: "house", house: "h1", house_live: null });
  // Start, then the move: the turn keeps running where it started.
  const startFirst = snapshotHandoff(EMPTY_CAMPUS, snapshot(10), [toH1], [{ bot_id: "a", busy: true, afterSeq: null }]).state;
  assert.equal(displayPlace(startFirst.bots.a, startFirst.liveActive.a), runtimePlace("claude-code-bridge"));
  assert.equal(botBadges(startFirst.bots.a, startFirst.liveActive.a).next, housePlace("h1"));
  // Move, then the start: the turn runs in the new house.
  const moveFirst = snapshotHandoff(EMPTY_CAMPUS, snapshot(10), [toH1], [{ bot_id: "a", busy: true, afterSeq: 11 }]).state;
  assert.equal(displayPlace(moveFirst.bots.a, moveFirst.liveActive.a), housePlace("h1"));
  // An end clears a running turn the snapshot read predated.
  const ended = snapshotHandoff(EMPTY_CAMPUS, snapshot(10, [bot("a", { runtime: "house", house: "h1" }, { active: MANSION })]), [],
    [{ bot_id: "a", busy: false, afterSeq: null }]).state;
  assert.equal(displayPlace(ended.bots.a, ended.liveActive.a), housePlace("h1"));
});

test("a seq-less (degraded) snapshot is loaded, flagged, and still takes frames", () => {
  const h = snapshotHandoff(EMPTY_CAMPUS, { ...snapshot(10, [bot("a", MANSION, { active: "unknown" })]), seq: null });
  assert.equal(h.state.loaded, true);
  assert.equal(h.state.degraded, true);
  assert.equal(h.gap, true);
  const r = applyEvent(h.state, moveEvent(40, "a", { runtime: "app" }), true);
  assert.equal(r.ignored, false);
  assert.equal(r.gap, true, "asks for a full snapshot");
  assert.deepEqual(r.moves, []);
  assert.equal(r.state.seq, 40);
  assert.equal(applyEvent(EMPTY_CAMPUS, moveEvent(41, "a", MANSION), true).ignored, true, "nothing applies before a snapshot");
});

test("a house first seen on the stream arrives with hidden tenants kept", () => {
  const e: HouseStateChanged = { _type: "house_state_changed", event_id: "hn", seq: 11, ts: "t", house_id: "h9", from: "down", to: "up", tenants: [], hidden_tenants: 2 };
  const r = applyEvent(loaded(), e, true);
  assert.equal(r.state.houses.h9.hidden_tenants, 2);
  assert.equal(r.state.houses.h9.configured, false);
});

test("a house state frame updates the house and tenants", () => {
  const e: HouseStateChanged = { _type: "house_state_changed", event_id: "h", seq: 11, ts: "t", house_id: "h2", from: "down", to: "up", tenants: ["a"] };
  const r = applyEvent(loaded(), e, true);
  assert.equal(r.state.houses.h2.state, "up");
  assert.deepEqual(r.state.houses.h2.tenants, ["a"]);
});

test("unknown active location and unreadable lease badge as unknown", () => {
  assert.equal(botBadges(bot("x", MANSION, { active: "unknown" })).unknown, true);
  assert.equal(botBadges(bot("y", { runtime: "house", house: "h1", house_live: null })).unknown, true);
  assert.equal(displayPlace(bot("z", { runtime: "" })), "unplaced");
});

test("parseCampusEvent rejects malformed frames", () => {
  assert.equal(parseCampusEvent(null), null);
  assert.equal(parseCampusEvent({ _type: "bot_location_changed", event_id: "x", seq: 1 }), null);
  assert.equal(parseCampusEvent({ _type: "bot_location_changed", event_id: "x", seq: 1, bot_id: "a", to: "h1" }), null);
  assert.ok(parseCampusEvent({ _type: "bot_location_changed", event_id: "x", seq: 1, bot_id: "a", to: null }));
  assert.deepEqual(
    (parseCampusEvent({ _type: "house_state_changed", event_id: "x", seq: 1, house_id: "h1", to: "up" }) as HouseStateChanged).tenants,
    [],
  );
});
