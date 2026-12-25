import { useSyncExternalStore } from "react";

/** One shared minute ticker for every "5m ago" on screen; runs only while subscribed. */
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => { now = Date.now(); listeners.forEach((notify) => notify()); }, 60_000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { clearInterval(timer); timer = undefined; }
  };
}

const read = () => now;

export function useMinuteNow() {
  // The third argument is for mockup tags, which are drawn with the server renderer.
  return useSyncExternalStore(subscribe, read, read);
}
