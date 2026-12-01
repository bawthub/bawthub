// A restart can outlive the first SSE hello. Retry the durable transcript
// for a bounded window instead of treating a successful reconnect as proof
// the server-owned approval continuation has already finished.
export const RESTART_RECOVERY_DELAYS_MS = [0, 3_000, 10_000, 30_000, 75_000, 150_000] as const;

export function createRestartRecoverySchedule({
  reconcile,
  scheduleTimer = setTimeout,
  cancelTimer = clearTimeout,
}: {
  reconcile: () => Promise<void>;
  scheduleTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  cancelTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}) {
  let scheduled = false;
  let inFlight = false;
  let disposed = false;
  const timers: ReturnType<typeof setTimeout>[] = [];

  return {
    schedule() {
      if (disposed || scheduled) return;
      scheduled = true;
      for (const [index, delay] of RESTART_RECOVERY_DELAYS_MS.entries()) {
        timers.push(scheduleTimer(() => {
          if (disposed) return;
          if (index === RESTART_RECOVERY_DELAYS_MS.length - 1) {
            // Delays ascend, so the last timer firing means all of them have.
            scheduled = false;
            timers.length = 0;
          }
          if (inFlight) return;
          inFlight = true;
          void Promise.resolve().then(reconcile).finally(() => { inFlight = false; });
        }, delay));
      }
    },
    dispose() {
      disposed = true;
      for (const timer of timers) cancelTimer(timer);
      timers.length = 0;
    },
  };
}
