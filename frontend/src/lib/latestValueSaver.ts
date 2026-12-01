/**
 * Debounced, serialized saves keyed by field: at most one write per key is in
 * flight, and only the newest requested value is ever reported as saved. An
 * edit made while a write is running is sent after it finishes, so a slow
 * older response can never overwrite a newer choice.
 */
export interface LatestValueSaverOptions<V, R> {
  delayMs: number;
  save: (key: string, value: V) => Promise<R>;
  /** The newest value for `key` was written; `result` is the server's answer. */
  onSaved: (key: string, value: V, result: R) => void;
  onSaving?: (key: string) => void;
  /** The newest value for `key` failed to save. */
  onError: (key: string, error: unknown) => void;
}

interface Slot<V> {
  latest: V;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
}

export function createLatestValueSaver<V, R>(options: LatestValueSaverOptions<V, R>) {
  const slots = new Map<string, Slot<V>>();

  const send = (key: string, slot: Slot<V>) => {
    const value = slot.latest;
    slot.inFlight = true;
    options.onSaving?.(key);
    const settle = (ok: boolean, payload: unknown) => {
      slot.inFlight = false;
      if (!Object.is(slot.latest, value)) {
        // A newer edit arrived meanwhile: send it now unless its pause is still running.
        if (slot.timer === null) send(key, slot);
        return;
      }
      if (slot.timer !== null) return;
      slots.delete(key);
      if (ok) options.onSaved(key, value, payload as R);
      else options.onError(key, payload);
    };
    options.save(key, value).then((result) => settle(true, result), (error: unknown) => settle(false, error));
  };

  const flush = (key: string, slot: Slot<V>) => {
    if (slot.timer !== null) clearTimeout(slot.timer);
    slot.timer = null;
    if (!slot.inFlight) send(key, slot);
  };

  return {
    change(key: string, value: V) {
      const slot = slots.get(key) ?? { latest: value, timer: null, inFlight: false };
      slot.latest = value;
      if (slot.timer !== null) clearTimeout(slot.timer);
      slot.timer = setTimeout(() => flush(key, slot), options.delayMs);
      slots.set(key, slot);
    },
    /** Send every pending edit now (e.g. when leaving the page). */
    flushAll() {
      for (const [key, slot] of slots) if (slot.timer !== null) flush(key, slot);
    },
  };
}
