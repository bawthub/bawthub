type ActiveTurnsByBot = Record<string, string[] | undefined>;

function setsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

interface LocalStream {
  botId: string;
  status: string;
  startedAt: number;
}

/**
 * Local HTTP streams the backend proves finished (TASK-2481). A sleeping phone
 * can lose the response socket without an error, leaving the reader waiting
 * forever, and a terminal event that cannot be matched by identity never
 * retires it; either keeps Stop and the rail busy for hours. A stream already
 * streaming when the active-bots request started, for a bot the backend then
 * reports idle, has no live turn behind it. Streams still awaiting admission,
 * or started during the request, are left alone.
 */
export function orphanedStreamKeys(
  streams: Readonly<Record<string, LocalStream>>,
  serverActive: ReadonlySet<string>,
  requestedAt: number,
): string[] {
  return Object.entries(streams)
    .filter(([, stream]) => stream.status === "streaming" &&
      stream.startedAt < requestedAt && !serverActive.has(stream.botId))
    .map(([key]) => key);
}

/**
 * Replace the provider's page-load active-bot snapshot with the backend's
 * latest authoritative set. Bots already represented by a live HTTP stream or
 * an SSE turn marker stay out of the hydrated set so each source has one owner.
 */
export function reconcileHydratedActiveBots(
  current: Set<string>,
  serverActive: ReadonlySet<string>,
  locallyStreaming: ReadonlySet<string>,
  activeTurnsByBot: ActiveTurnsByBot,
): Set<string> {
  const next = new Set<string>();
  for (const botId of serverActive) {
    if (locallyStreaming.has(botId)) continue;
    if (activeTurnsByBot[botId]?.length) continue;
    next.add(botId);
  }
  return setsEqual(current, next) ? current : next;
}
