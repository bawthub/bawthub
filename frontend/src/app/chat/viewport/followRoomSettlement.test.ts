import assert from "node:assert/strict";
import test from "node:test";
import { FollowRoomSettlement, FOLLOW_ROOM_QUIET_MS, type SettlementScheduler } from "./followRoomSettlement";

function fixture() {
  let now = 0;
  let reduced = false;
  let nextId = 0;
  const jobs = new Map<number, { at: number; callback: () => void }>();
  const schedule = (callback: () => void, delay: number) => {
    const id = ++nextId;
    jobs.set(id, { at: now + delay, callback });
    return id;
  };
  const scheduler: SettlementScheduler = {
    now: () => now,
    reducedMotion: () => reduced,
    timeout: schedule,
    clearTimeout: (id) => { jobs.delete(id); },
    frame: (callback) => schedule(callback, 16),
    cancelFrame: (id) => { jobs.delete(id); },
  };
  const settlement = new FollowRoomSettlement(scheduler);
  let room = 400;
  let animate = true;
  const samples: number[] = [];
  const correct = () => {
    room = settlement.advance(room, false, correct, animate);
    samples.push(room);
  };
  return {
    settlement, jobs, samples,
    get room() { return room; },
    setRoom(value: number, activity = false) { room = settlement.advance(value, activity, correct, animate); },
    setAnimation(enabled: boolean) { animate = enabled; },
    reduced() { reduced = true; },
    jump(ms: number) { now += ms; },
    run(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...jobs].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        jobs.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].callback();
      }
      now = Math.max(now, end);
    },
    correct,
  };
}

test("collapse room waits for quiet, then drains without new content or a live turn", () => {
  const f = fixture();
  f.setRoom(400, true);
  f.run(FOLLOW_ROOM_QUIET_MS - 1);
  assert.equal(f.room, 400);
  f.run(81);
  assert.ok(f.room < 400 && f.room > 390);
  f.run(8000);
  assert.equal(f.room, 0);
  assert.equal(f.jobs.size, 0);
  assert.ok(f.samples.every((value, index) => index === 0 || value <= f.samples[index - 1]));
  assert.ok(f.samples.every((value, index) => index === 0 || f.samples[index - 1] - value <= 12));
});

test("the drop accelerates through landing rather than easing out", () => {
  const f = fixture();
  f.setRoom(400);
  f.run(FOLLOW_ROOM_QUIET_MS);
  f.run(160);
  const firstDrop = 400 - f.room;
  assert.ok(firstDrop > 0 && firstDrop < 10, "starts gently from rest");
  f.run(160);
  const secondDrop = 400 - firstDrop - f.room;
  assert.ok(secondDrop > firstDrop * 2, "each interval gains speed");
  f.run(2000);
  const steps = f.samples.slice(1).map((room, i) => ({ room, delta: f.samples[i] - room }))
    .filter(({ room, delta }) => room > 0 && delta > 0);
  for (let i = 1; i < steps.length; i++) {
    assert.ok(steps[i].delta >= steps[i - 1].delta - 0.0001, "must not brake before landing");
  }
  assert.equal(f.room, 0);
  assert.equal(f.jobs.size, 0);
});

test("a new tool pauses a descent and starts a fresh quiet period", () => {
  const f = fixture();
  f.setRoom(400);
  f.run(2000);
  const midway = f.room;
  assert.ok(midway < 400);
  f.setRoom(midway, true);
  f.run(FOLLOW_ROOM_QUIET_MS);
  assert.equal(f.room, midway);
  f.run(80);
  assert.ok(f.room < midway && f.room > midway - 10);
});

test("another collapse replenishes room without restoring already settled space", () => {
  const f = fixture();
  f.setRoom(400);
  f.run(2300);
  const replenished = f.room + 40;
  f.setRoom(replenished);
  f.run(FOLLOW_ROOM_QUIET_MS);
  assert.equal(f.room, replenished);
  f.run(8000);
  assert.equal(f.room, 0);
});

test("ordinary text growth consumes room without restarting the quiet timer", () => {
  const f = fixture();
  f.setRoom(400);
  f.run(1000);
  f.setRoom(300);
  f.run(600);
  assert.ok(f.room < 300);
});

test("repeated observer corrections do not postpone settlement or duplicate frames", () => {
  const f = fixture();
  f.setRoom(400);
  for (let i = 0; i < 20; i++) {
    f.run(100);
    f.correct();
    assert.equal(f.jobs.size, 1);
  }
  assert.ok(f.room < 400);
});

test("lock, suspension, navigation and unmount cancellation invalidate queued work", () => {
  const f = fixture();
  f.setRoom(400);
  const late = [...f.jobs.values()][0].callback;
  f.settlement.cancel();
  late();
  f.run(10000);
  assert.equal(f.jobs.size, 0);
  assert.equal(f.samples.length, 0);
  f.setRoom(200);
  f.run(FOLLOW_ROOM_QUIET_MS);
  assert.equal(f.room, 200);
});

test("resuming after a gesture starts a fresh quiet period without catch-up", () => {
  const f = fixture();
  f.setRoom(400);
  f.run(2000);
  const before = f.room;
  f.settlement.cancel();
  f.run(400);
  f.correct(); // the controller's shared gesture retry
  f.run(FOLLOW_ROOM_QUIET_MS);
  assert.equal(f.room, before);
  f.run(100);
  assert.ok(f.room < before);
});

test("collapse animation off holds the room in place without a timeout or frame", () => {
  const f = fixture();
  f.setAnimation(false);
  f.setRoom(400, true);
  assert.equal(f.room, 400);
  assert.equal(f.jobs.size, 0);
  f.setRoom(150);
  assert.equal(f.room, 150);
  f.setRoom(0);
  assert.equal(f.room, 0);
});

test("turning animation off freezes a descent; turning it back on starts fresh", () => {
  const f = fixture();
  f.setRoom(400);
  f.run(2000);
  assert.ok(f.room > 0 && f.room < 400);
  const late = [...f.jobs.values()][0].callback;
  const frozen = f.room;
  f.setAnimation(false);
  f.correct();
  assert.equal(f.room, frozen);
  const samples = f.samples.length;
  late();
  assert.equal(f.room, frozen);
  assert.equal(f.samples.length, samples);
  assert.equal(f.jobs.size, 0);
  f.setAnimation(true);
  f.setRoom(200);
  f.run(FOLLOW_ROOM_QUIET_MS);
  assert.equal(f.room, 200);
  f.run(80);
  assert.ok(f.room < 200);
});

test("reduced motion clears after the quiet delay without animated frames", () => {
  const f = fixture();
  f.reduced();
  f.setRoom(400);
  f.run(FOLLOW_ROOM_QUIET_MS - 1);
  assert.equal(f.room, 400);
  f.run(1);
  assert.equal(f.room, 0);
  assert.equal(f.jobs.size, 0);
});

test("background-tab time cannot create a large catch-up jump", () => {
  const f = fixture();
  f.setRoom(400);
  f.run(2000);
  const before = f.room;
  f.jump(60000);
  f.run(0);
  assert.ok(before - f.room <= 24);
  assert.ok(f.room > 0);
});

test("content filling all the room cancels further settlement", () => {
  const f = fixture();
  f.setRoom(400);
  f.setRoom(0);
  f.run(10000);
  assert.equal(f.room, 0);
  assert.equal(f.jobs.size, 0);
});
