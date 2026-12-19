/**
 * TASK-3465: one shared frame scheduler capped at ~30 fps for our own
 * continuous decorative loops (mic meters, orbs, subtitle cursors).
 *
 * `requestCappedFrame(cb)` is a drop-in for requestAnimationFrame: the
 * callback runs on a real animation frame, but no more than once every
 * ~33 ms. Between runs it waits on a timer, not on rAF, so an idle gap
 * requests no frames from the browser at all. All callers share one pump,
 * so several loops still cost one frame.
 *
 * Not for scrolling, drag or gesture follow-through: those stay on raw rAF.
 */
const FRAME_MS = 1000 / 30;
// A vsync lands up to a frame late, so allow a little slack before deferring.
const SLACK_MS = 4;

type Cb = (now: number) => void;

let nextId = 1;
const queue = new Map<number, Cb>();
let raf = 0;
let timer: ReturnType<typeof setTimeout> | 0 = 0;
let lastRun = -Infinity;

function pump(now: number) {
  raf = 0;
  if (!queue.size) return;
  const wait = FRAME_MS - (now - lastRun);
  if (wait > SLACK_MS) {
    timer = setTimeout(() => { timer = 0; schedule(); }, wait - SLACK_MS);
    return;
  }
  lastRun = now;
  const run = [...queue.values()];
  queue.clear();
  for (const cb of run) cb(now);
}

function schedule() {
  if (!raf && !timer && queue.size) raf = requestAnimationFrame(pump);
}

export function requestCappedFrame(cb: Cb): number {
  const id = nextId++;
  queue.set(id, cb);
  schedule();
  return id;
}

export function cancelCappedFrame(id: number): void {
  queue.delete(id);
  if (queue.size) return;
  if (raf) { cancelAnimationFrame(raf); raf = 0; }
  if (timer) { clearTimeout(timer); timer = 0; }
}
