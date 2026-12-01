import { useEffect } from "react";

interface WakeLockApi {
  request(type: "screen"): Promise<WakeLockSentinel>;
}

interface VisibilityTarget {
  visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

/**
 * Hold a screen wake lock until `stop()`. Browsers drop the lock whenever the
 * page is hidden, so it is re-acquired each time the page becomes visible. A
 * request still in flight when `stop()` runs is released as soon as it resolves.
 */
export function holdWakeLock(wakeLock: WakeLockApi, doc: VisibilityTarget): () => void {
  let stopped = false;
  let sentinel: WakeLockSentinel | null = null;
  let pending = false;

  const release = (lock: WakeLockSentinel) => {
    lock.release().catch((err) => console.error("Failed to release wake lock:", err));
  };

  const acquire = async () => {
    if (stopped || pending || (sentinel && !sentinel.released) || doc.visibilityState !== "visible") return;
    pending = true;
    try {
      const lock = await wakeLock.request("screen");
      if (stopped) release(lock);
      else sentinel = lock;
    } catch (err) {
      console.error("Failed to acquire wake lock:", err);
    } finally {
      pending = false;
    }
  };

  const onVisibility = () => {
    if (doc.visibilityState === "visible") void acquire();
  };

  doc.addEventListener("visibilitychange", onVisibility);
  void acquire();

  return () => {
    stopped = true;
    doc.removeEventListener("visibilitychange", onVisibility);
    if (sentinel) release(sentinel);
    sentinel = null;
  };
}

const useWakeLock = (shouldPreventSleep: boolean) => {
  useEffect(() => {
    if (!shouldPreventSleep || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    return holdWakeLock(navigator.wakeLock, document);
  }, [shouldPreventSleep]);
};

export default useWakeLock;
