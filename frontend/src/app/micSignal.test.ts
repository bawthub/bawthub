import assert from "node:assert/strict";
import { test } from "node:test";
import { newSignalWatch, startMicMeter, useOpenMic, watchSignal } from "./micSignal";

const QUIET_ROOM = 0.0002;

/** Feed one peak every 250 ms for `ms`. */
function feed(watch: ReturnType<typeof newSignalWatch>, peak: number, from: number, ms: number) {
  for (let t = from; t <= from + ms; t += 250) watch = watchSignal(watch, peak, t);
  return watch;
}

test("a mic that never delivers anything is reported after four seconds", () => {
  const watch = newSignalWatch(0);
  assert.equal(feed(watch, 0, 0, 3_750).signal, "waiting");
  assert.equal(feed(watch, 0, 0, 4_000).signal, "silent");
});

test("a quiet room is not silence", () => {
  assert.equal(feed(newSignalWatch(0), QUIET_ROOM, 0, 60_000).signal, "sound");
});

test("a working mic that gates its pauses to zero is given longer, and sound clears the warning", () => {
  let watch = feed(newSignalWatch(0), 0.2, 0, 1_000);
  watch = feed(watch, 0, 1_250, 14_000);
  assert.equal(watch.signal, "sound");
  watch = feed(watch, 0, 15_250, 1_000);
  assert.equal(watch.signal, "silent");
  assert.equal(watchSignal(watch, 0.1, 17_000).signal, "sound");
});

test("a closing mic doesn't clear the one that took over", () => {
  const context = {} as AudioContext;
  const first = startMicMeter(context, {} as AudioNode);
  first.opened("Desk mic");
  const second = startMicMeter(context, {} as AudioNode);
  second.opened("Headset");
  first.stop();
  assert.equal(useOpenMic.getState().label, "Headset");
  second.stop();
  assert.equal(useOpenMic.getState().label, null);
});
