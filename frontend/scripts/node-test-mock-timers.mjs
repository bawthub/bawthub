// Loaded into each test-file process by run-strict-node-tests.mjs.
//
// Node's mocked clock finds a timer to clear by its place in the queue, and
// resetting the clock empties the queue without forgetting those places. Code
// that kept a handle from an earlier test and clears it during a later one then
// removes whichever timer has that place now, which never fires (TASK-4800).
// So forget them on reset.
import { mock } from "node:test";

const clock = Object.getPrototypeOf(mock.timers);
const { enable, reset } = clock;
const handles = new WeakMap();

clock.enable = function (...args) {
  const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
  enable.apply(this, args);
  const made = [];
  handles.set(this, made);
  for (const name of Object.keys(real)) {
    const mocked = globalThis[name];
    if (mocked === real[name]) continue;
    const kept = (...timer) => {
      const handle = mocked(...timer);
      made.push(handle);
      return handle;
    };
    globalThis[name] = Object.defineProperties(kept, Object.getOwnPropertyDescriptors(mocked));
  }
};

clock.reset = function () {
  reset.call(this);
  for (const handle of handles.get(this) ?? []) handle.priorityQueuePosition = undefined;
  handles.delete(this);
};
