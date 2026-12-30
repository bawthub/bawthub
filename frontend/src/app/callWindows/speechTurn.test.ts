import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { rig } from "../chat/voice/outputArbiterRig";
import { ALONE_MS, createSpeechTurn } from "./speechTurn";

type Frame = Record<string, unknown>;

/** One window's output queue, connected to the server's turns. */
function windowRig() {
  const sent: Frame[] = [];
  const speech = createSpeechTurn();
  const r = rig({ turn: speech.gate });
  speech.gate.listen(() => r.arbiter.turnCame(), () => r.arbiter.hushed());
  const link = speech.open((frame) => sent.push(frame));
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const reply = (turnId: string, page: number) => {
    r.arbiter.turnStart("A", "bot-a", turnId);
    r.arbiter.audio("A", turnId, r.page(page));
  };
  return { ...r, sent, link, settle, reply, playing: (page: number) => !!r.tagOf(page)?.includes("#") };
}

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

test("a reply is held until this window's turn comes, then plays from its start", async () => {
  const w = windowRig();
  w.link.receive({ type: "speech" });
  w.arbiter.turnStart("A", "bot-a", "t1");
  await w.settle();
  assert.deepEqual(w.sent, [], "a bot with nothing to say yet holds nobody up");
  assert.equal(w.arbiter.getState().speaking?.turnId, "t1");
  w.arbiter.audio("A", "t1", w.page(1));
  w.advance(60_000);
  w.arbiter.audio("A", "t1", w.page(2));
  w.arbiter.tick();
  await w.settle();
  assert.deepEqual(w.sent, [{ type: "speak", reply: "bot-a|t1#1", read_aloud: false, waited_ms: 0 }]);
  assert.equal(w.arbiter.getState().speaking, null);
  assert.equal(w.arbiter.phaseOf("A", "t1"), "waiting:other_window");
  assert.deepEqual(w.log.decoded, []);
  w.link.receive({ type: "speak", reply: "bot-a|t1#1" });
  await w.settle();
  assert.ok(w.playing(1) && w.playing(2));
  assert.deepEqual(w.arbiter.getState().skipped, []);
  w.arbiter.done("A", "t1");
  await w.settle();
  assert.deepEqual(w.sent.at(-1), { type: "spoken" });
});

test("each reply asks for its own turn", async () => {
  const w = windowRig();
  w.link.receive({ type: "speech" });
  w.reply("t1", 1);
  w.link.receive({ type: "speak", reply: "bot-a|t1#1" });
  await w.settle();
  w.arbiter.turnStart("B", "bot-b", "t2");
  w.arbiter.audio("B", "t2", w.page(2));
  w.arbiter.done("A", "t1");
  await w.settle();
  assert.equal(w.sent.at(-1)?.reply, "bot-b|t2#1");
  assert.equal(w.playing(2), false);
  w.link.receive({ type: "speak", reply: "bot-a|t1#1" });
  await w.settle();
  assert.equal(w.playing(2), false, "a turn for the last reply is not one for this");
});

test("without a server, or once it stays away, replies play at once", async () => {
  const w = windowRig();
  w.reply("t1", 1);
  await w.settle();
  assert.equal(w.playing(1), false, "it may be about to connect");
  mock.timers.tick(ALONE_MS);
  await w.settle();
  assert.equal(w.playing(1), true);
  const phone = rig();
  phone.arbiter.turnStart("A", "bot-a", "t1");
  phone.arbiter.audio("A", "t1", phone.page(1));
  await w.settle();
  assert.ok(phone.tagOf(1)?.includes("#"));
});

test("a short drop keeps a waiting reply waiting, and it asks again", async () => {
  const w = windowRig();
  w.link.receive({ type: "speech" });
  w.reply("t1", 1);
  w.link.offline();
  mock.timers.tick(ALONE_MS - 1);
  await w.settle();
  assert.equal(w.playing(1), false);
  w.link.receive({ type: "speech" });
  mock.timers.tick(ALONE_MS);
  await w.settle();
  assert.equal(w.playing(1), false);
  assert.equal(w.sent.filter((f) => f.type === "speak").length, 2);
});

test("read-aloud waits for the other window to stop", async () => {
  const w = windowRig();
  w.link.receive({ type: "speech" });
  let granted = false;
  void w.arbiter.manualStart(() => {}).then((g) => { granted = !!g; });
  await w.settle();
  assert.equal(granted, false);
  const ask = w.sent.at(-1)!;
  assert.equal(ask.read_aloud, true);
  w.link.receive({ type: "speak", reply: ask.reply });
  await w.settle();
  assert.equal(granted, true);
});

test("read-aloud in another window stops this one, reading or replying", async () => {
  const w = windowRig();
  w.link.receive({ type: "speech" });
  w.reply("t1", 1);
  w.link.receive({ type: "speak", reply: "bot-a|t1#1" });
  await w.settle();
  w.link.receive({ type: "hush" });
  assert.equal(w.arbiter.getState().skipped[0].reason, "read_aloud");
  assert.deepEqual(w.sent.at(-1), { type: "spoken" });

  let lost = 0;
  void w.arbiter.manualStart(() => { lost++; });
  await w.settle();
  w.link.receive({ type: "speak", reply: w.sent.at(-1)!.reply });
  await w.settle();
  w.link.receive({ type: "hush" });
  assert.equal(lost, 1);
  assert.equal(w.arbiter.getState().manual, false);
  assert.deepEqual(w.sent.at(-1), { type: "spoken" });
});

test("TASK-4681: each bubble takes its own turn, so another window's goes in between", async () => {
  const w = windowRig();
  w.link.receive({ type: "speech" });
  w.reply("t1", 1);
  w.link.receive({ type: "speak", reply: "bot-a|t1#1" });
  await w.settle();
  w.arbiter.bubbleEnd("A", "t1");
  await w.settle();
  assert.deepEqual(w.sent.at(-1), { type: "spoken" }, "its bot works on, the other window may speak");
  w.arbiter.audio("A", "t1", w.page(2));
  w.arbiter.bubbleEnd("A", "t1");
  w.advance(400);
  w.arbiter.audio("A", "t1", w.page(3));
  await w.settle();
  w.link.receive({ type: "speak", reply: "bot-a|t1#1" });
  await w.settle();
  assert.equal(w.playing(2), false, "a turn for the last bubble is not one for this");
  w.advance(5_000);
  const before = w.sent.length;
  w.link.receive({ type: "speak", reply: "bot-a|t1#2" });
  await w.settle();
  assert.deepEqual([w.playing(2), w.playing(3)], [true, false], "the one after waits again");
  // One step, and in line since it arrived: giving the turn up first would let
  // a bubble that came later go ahead of it.
  assert.deepEqual(w.sent.slice(before), [{ type: "speak", reply: "bot-a|t1#3", read_aloud: false, waited_ms: 5_000 }]);
  w.link.receive({ type: "speak", reply: "bot-a|t1#3" });
  await w.settle();
  assert.equal(w.playing(3), true);
});

test("TASK-4681: asking again after a drop says how long it has waited by then", async () => {
  const w = windowRig();
  w.link.receive({ type: "speech" });
  w.reply("t1", 1);
  w.link.offline();
  w.advance(3_000);
  w.link.receive({ type: "speech" });
  assert.equal(w.sent.at(-1)?.waited_ms, 3_000);
});
