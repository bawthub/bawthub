/**
 * Per-bot composer submit lock (double-submit protection).
 *
 * A composer send consumes the draft and the attached images, but image
 * uploads (and agent steer resolution) are awaited before the composer is
 * emptied. Without a lock, a second click or Enter in that window re-sends
 * the same images — the classic laggy-network double post.
 *
 * The lock is acquired synchronously on the click, so two events in the same
 * frame cannot both pass, and it is keyed by bot so every send hook (thread +
 * continuous, standalone hosts) shares one gate. Bare /new also takes this
 * lock, through acknowledgement of its reset. Other explicit override sends
 * (retries, commit prompts) do not consume the composer and bypass it.
 */

const pending = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/**
 * Take the composer lock for `botId`. Returns a release function, or `null`
 * if a composer send for this bot is already in flight. Release is
 * idempotent.
 */
export function acquireComposerSubmit(botId: string): (() => void) | null {
  if (pending.has(botId)) return null;
  pending.add(botId);
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    pending.delete(botId);
    emit();
  };
}

export function isComposerSubmitPending(botId: string): boolean {
  return pending.has(botId);
}

const outgoing = new Set<Promise<unknown>>();

/**
 * TASK-5039: the lock opens once a send is dispatched, so the next message can
 * be written. `answered` settles later, when the server has the message or its
 * failure is dealt with; until then a page reload could lose it.
 */
export function trackOutgoingSend(answered: Promise<unknown>): void {
  outgoing.add(answered);
  const done = () => { outgoing.delete(answered); emit(); };
  answered.then(done, done);
}

/** True while a reload could lose any chat's message: being sent, or not yet answered. */
export function isAnySendGoingOut(): boolean {
  return pending.size > 0 || outgoing.size > 0;
}

export function subscribeComposerSubmit(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
