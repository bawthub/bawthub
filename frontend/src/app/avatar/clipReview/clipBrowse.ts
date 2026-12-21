/**
 * TASK-3626: stepping back and forward through idle clips to rate one.
 * Back retraces what actually played; forward retraces it again, then goes on
 * through the rest of the clips in catalog order. Pure, so the viewer only
 * holds whatever clip `heldClip` names.
 */

export interface ClipRef {
  clipId: string;
  label: string;
}

/** The clips stepped through so far, and which one is held. */
export interface Browse {
  trail: ClipRef[];
  at: number;
}

const ref = (c: ClipRef): ClipRef => ({ clipId: c.clipId, label: c.label });

/** The trail starts as what played on its own, ending with what's showing if that is an idle clip. */
function start(history: ClipRef[]): Browse {
  const trail = history.map(ref);
  return { trail, at: trail.length - 1 };
}

export function heldClip(b: Browse | null): ClipRef | null {
  return b && b.at >= 0 ? b.trail[b.at] ?? null : null;
}

/**
 * TASK-3642: Loop holds the idle clip showing now, so Back and Forward carry on
 * from it, always that exact clip (a shared idle under an idle pack included;
 * the motion says whether it can hold it). Null when no idle clip is showing.
 */
export function loopShowing(history: ClipRef[], showing: ClipRef | null): Browse | null {
  if (!showing) return null;
  const s = start(history);
  if (s.trail.at(-1)?.clipId === showing.clipId) return s;
  return { trail: [...s.trail, ref(showing)], at: s.trail.length };
}

/** Whether Back has somewhere to go. */
export function canStepBack(b: Browse | null, history: ClipRef[], showingId: string | null): boolean {
  if (b) return b.at > 0;
  return history.length > (history.at(-1)?.clipId === showingId ? 1 : 0);
}

/**
 * One step back. The first step lands on the clip before the one showing
 * (or on the last idle clip, when something else such as talking is showing).
 */
export function stepBack(b: Browse | null, history: ClipRef[], showingId: string | null): Browse | null {
  if (b) return b.at > 0 ? { ...b, at: b.at - 1 } : b;
  if (!canStepBack(null, history, showingId)) return null;
  const s = start(history);
  return s.trail[s.at].clipId === showingId ? { ...s, at: s.at - 1 } : s;
}

/** One step forward: along the trail while it lasts, then the next clip in `pool` after the held one. */
export function stepForward(b: Browse | null, history: ClipRef[], showingId: string | null, pool: ClipRef[]): Browse | null {
  let s = b ?? start(history);
  if (!b && showingId && s.trail.at(-1)?.clipId !== showingId) {
    // Something else is showing: forward starts from where the idle clips left off.
    const showing = pool.find((c) => c.clipId === showingId);
    if (showing) s = { trail: [...s.trail, ref(showing)], at: s.trail.length };
  }
  if (s.at < s.trail.length - 1) return { ...s, at: s.at + 1 };
  if (!pool.length) return b;
  const from = heldClip(s);
  const i = from ? pool.findIndex((c) => c.clipId === from.clipId) : -1;
  const next = pool[(i + 1) % pool.length];
  return { trail: [...s.trail, ref(next)], at: s.trail.length };
}
