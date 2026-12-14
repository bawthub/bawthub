/**
 * TASK-3197: one /api/chat/auth read per page load. SignInGate's probe primes
 * the payload; UserGate takes it once (a retry or "user required" re-run
 * fetches again), and the account menu reads its labels from it.
 */
let primed: Record<string, unknown> | null = null;
let takenByGate = false;

export function primeBootAuth(payload: unknown): void {
  primed = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  takenByGate = false;
}

/** UserGate read the probe itself (retry, user-required re-run): labels follow it. */
export function noteGateAuth(payload: unknown): void {
  primed = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  takenByGate = true;
}

/** The primed payload for UserGate, at most once per probe. */
export function takeBootAuthForGate(): Record<string, unknown> | null {
  if (takenByGate || !primed) return null;
  takenByGate = true;
  return primed;
}

/** The latest primed payload, for labels only. */
export function peekBootAuth(): Record<string, unknown> | null {
  return primed;
}

/** Profile count read while resolving the user, handed to FirstRunGate once. */
let bootUserCount: number | null | undefined;

export function primeBootUserCount(count: number | null): void {
  bootUserCount = count;
}

/**
 * Only a positive count is handed over: a zero can go stale when /setup creates
 * the first admin, so "no users" is always re-read.
 */
export function takeBootUserCount(): number | undefined {
  const value = bootUserCount;
  bootUserCount = undefined;
  return typeof value === "number" && value > 0 ? value : undefined;
}
