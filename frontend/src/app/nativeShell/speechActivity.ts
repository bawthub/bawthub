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

/** Test hook. */
export function resetSpeechActivityForTests(): void {
  active.clear();
  listeners.clear();
}
