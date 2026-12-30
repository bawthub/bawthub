/** A reply's saved-audio status as history reports it (TASK-1115). */
import type { ResponseAudioInfo } from "./responseAudioInfo";
import { refreshSavingEntries, useResponseAudio } from "./responseAudioStore";

/**
 * Fold a history descriptor in. History is authoritative over a stale
 * `recording` entry (a missed finalize event); it never regresses a terminal
 * stream state. A `recording` descriptor queues one bounded lookup.
 */
export function reconcileHistoryAudio(messageId: string, info: ResponseAudioInfo): void {
  const current = useResponseAudio.getState().byId[messageId];
  // A failed read can be provisional (expired upload lease, TASK-2464): saved
  // audio reported by history replaces any entry that isn't playable.
  if (!current || (current.status === "recording" && info.status !== "recording")
      || (info.available && !current.available)) {
    useResponseAudio.getState().set(messageId, info);
  }
  if (info.status === "recording" || current?.status === "recording") queueSavingLookup();
}

let lookupQueued = false;
function queueSavingLookup(): void {
  if (lookupQueued) return;
  lookupQueued = true;
  queueMicrotask(() => {
    lookupQueued = false;
    void refreshSavingEntries();
  });
}
