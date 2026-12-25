/**
 * TASK-2951: which spoken replies are playing right now, outside a call.
 *
 * Reply players (chat auto-speak, the Speak button) report here; the native
 * shell bridge asks the phone to pause or lower other apps' music while any
 * reply plays and lets it resume afterwards. In a browser nothing listens.
 */
type Listener = (playing: boolean) => void;

const active = new Set<string>();
const listeners = new Set<Listener>();

export function reportSpeechPlaying(source: string, playing: boolean): void {
  const before = active.size > 0;
  if (playing) active.add(source);
  else active.delete(source);
  const after = active.size > 0;
  if (before !== after) for (const l of listeners) l(after);
  notifyPending();
}

export function isSpeechPlaying(): boolean {
  return active.size > 0;
}

export function onSpeechPlayingChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * TASK-4056: speech that is playing or waiting its turn. A page reload would
 * lose it, so the new-build check waits for this to clear. Separate from
 * "playing", which decides when other apps' music pauses.
 */
let waiting = false;
const pendingListeners = new Set<Listener>();
let wasPending = false;

function notifyPending(): void {
  const now = isSpeechPending();
  if (now === wasPending) return;
  wasPending = now;
  for (const l of pendingListeners) l(now);
}

export function reportSpeechWaiting(next: boolean): void {
  waiting = next;
  notifyPending();
}

export function isSpeechPending(): boolean {
  return waiting || active.size > 0;
}

export function onSpeechPendingChange(listener: Listener): () => void {
  pendingListeners.add(listener);
  return () => {
    pendingListeners.delete(listener);
  };
}

/** Test hook. */
export function resetSpeechActivityForTests(): void {
  active.clear();
  listeners.clear();
  waiting = false;
  wasPending = false;
  pendingListeners.clear();
}
