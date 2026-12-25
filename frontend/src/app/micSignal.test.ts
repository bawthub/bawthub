import assert from "node:assert/strict";
import { test } from "node:test";
import { newSignalWatch, startMicMeter, useOpenMic, watchSignal } from "./micSignal";

const QUIET_ROOM = 0.0002;

/** Feed one peak every 250 ms for `ms`. */
function feed(watch: ReturnType<typeof newSignalWatch>, peak: number, from: number, ms: number, delivering = true) {
  for (let t = from; t <= from + ms; t += 250) watch = watchSignal(watch, peak, t, delivering);
  return watch;
}

test("a mic that never delivers anything is reported after ten seconds", () => {
  const watch = newSignalWatch(0);
  assert.equal(feed(watch, 0, 0, 9_750).signal, "waiting");
  assert.equal(feed(watch, 0, 0, 10_000).signal, "silent");
});

test("a quiet room is not silence", () => {
  assert.equal(feed(newSignalWatch(0), QUIET_ROOM, 0, 60_000).signal, "sound");
});

test("a mic that was heard may send zeros for as long as nobody talks", () => {
  const heard = feed(newSignalWatch(0), 0.2, 0, 1_000);
  assert.equal(feed(heard, 0, 1_250, 600_000).signal, "sound");
});

test("a mic that was heard and then muted or ended by the device is reported, and sound clears it", () => {
  let watch = feed(newSignalWatch(0), 0.2, 0, 1_000);
  watch = feed(watch, 0, 1_250, 60_000);
  watch = feed(watch, 0, 61_500, 9_000, false);
  assert.equal(watch.signal, "sound");
  watch = feed(watch, 0, 70_750, 1_000, false);
  assert.equal(watch.signal, "silent");
  assert.equal(watchSignal(watch, 0.1, 72_000, true).signal, "sound");
});

test("a closing mic doesn't clear the one that took over", () => {
  const context = {} as AudioContext;
  const first = startMicMeter(context, {} as AudioNode);
  first.opened({ label: "Desk mic" } as MediaStreamTrack);
  const second = startMicMeter(context, {} as AudioNode);
  second.opened({ label: "Headset" } as MediaStreamTrack);
  first.stop();
  assert.equal(useOpenMic.getState().label, "Headset");
  second.stop();
  assert.equal(useOpenMic.getState().label, null);
});
