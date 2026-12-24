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
 * streaming when the running turns were requested, for a bot with none, has no live turn behind it. Streams still awaiting admission,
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
