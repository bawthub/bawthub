/** The live speech output a replay holds while it plays. */
export interface LiveSink {
  hold(): void;
  release(): void;
  /** Drop speech already queued on the live output. */
  flush?(): void;
  /** Seconds written to the live output but not heard yet. */
  buffered?(): number;
}

// Several streaming engines can be mounted at once (avatar page plus a pinned
// chat pane). Each registers its own sink; the newest live one owns the output,
// and unregistering one hands ownership back to the previous instead of
// leaving no sink at all. (TASK-3273)
let sinks: LiveSink[] = [];
let wanted = false;
/** The owning sink was told to hold. */
let held = false;

export const liveSink = (): LiveSink | undefined => sinks.at(-1);

/** Holds or releases the live output; returns `want`. */
export function holdLiveSink(want: boolean): boolean {
  wanted = want;
  const sink = liveSink();
  if (!sink) return want;
  if (want) sink.hold();
  else if (held) sink.release();
  held = want;
  return want;
}

/** Register a sink; returns its unregister. `null` clears every sink. */
export function registerLiveSink(sink: LiveSink | null): () => void {
  held = false;
  if (!sink) {
    sinks = [];
    wanted = false;
    return () => {};
  }
  sinks = [...sinks.filter((s) => s !== sink), sink];
  return () => {
    const owner = liveSink() === sink;
    sinks = sinks.filter((s) => s !== sink);
    if (!owner) return;
    held = false;
    holdLiveSink(wanted);
  };
}
