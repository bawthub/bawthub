/**
 * TASK-5039: whether any dictation is running, from the mic tap until its last
 * words are in the field. A page reload would cut it off, so the new-build
 * check waits for it. Counted per session: split screen has a mic per chat.
 */
const running = new Set<symbol>();
const endListeners = new Set<() => void>();

/** Report a dictation as running; call the returned function when it is over. */
export function beginDictation(): () => void {
  const session = Symbol("dictation");
  running.add(session);
  return () => {
    if (running.delete(session) && !running.size) for (const l of endListeners) l();
  };
}

export function isDictationRunning(): boolean {
  return running.size > 0;
}

/** Called when the last running dictation ends. */
export function onDictationEnd(listener: () => void): () => void {
  endListeners.add(listener);
  return () => { endListeners.delete(listener); };
}
