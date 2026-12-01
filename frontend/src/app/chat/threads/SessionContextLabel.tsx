/** Shared title/date presentation for the inline boundary and composer strip. */
export function SessionContextLabel({ sessionId, title, sessionStartedAt }: {
  sessionId: string;
  title: string | null;
  sessionStartedAt: number | null;
}) {
  const started = sessionStartedAt == null ? null : new Date(sessionStartedAt * 1000);
  return <>
    {title ?? `Session ${sessionId.slice(0, 8)}`}
    {started && Number.isFinite(started.getTime()) && <> · <time dateTime={started.toISOString()}>
      {started.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" })}
    </time></>}
  </>;
}
