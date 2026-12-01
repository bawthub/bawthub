// Pure draft model for a TTS settings section (TASK-946).
//
// A section's draft is NOT a full snapshot copy. It is the saved baseline plus
// the keys the user actually touched ("edits"). That way a refresh — or a save
// from another tab — can move the baseline without the draft pinning stale
// values for fields the user never edited, and a save only sends touched keys.

export type Edits<S> = Partial<S>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function has<S extends object>(edits: Edits<S>, key: keyof S): boolean {
  return Object.prototype.hasOwnProperty.call(edits, key);
}

/** What the section renders: baseline with the user's touched keys on top. */
export function applyEdits<S extends object>(baseline: S, edits: Edits<S>): S {
  return { ...baseline, ...edits };
}

/** Touched keys whose value still differs from the baseline — the PATCH body. */
export function pendingDelta<S extends object>(baseline: S, edits: Edits<S>): Partial<S> {
  const delta: Partial<S> = {};
  for (const key of Object.keys(edits) as (keyof S)[]) {
    if (!same(edits[key], baseline[key])) delta[key] = edits[key];
  }
  return delta;
}

/**
 * Drop edits that a completed save persisted. An edit made while the save was
 * in flight (value no longer equal to what was sent) survives.
 */
export function settleEdits<S extends object>(edits: Edits<S>, sent: Partial<S>): Edits<S> {
  const next: Edits<S> = {};
  for (const key of Object.keys(edits) as (keyof S)[]) {
    if (has(sent, key) && same(edits[key], sent[key])) continue;
    next[key] = edits[key];
  }
  return next;
}
