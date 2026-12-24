/**
 * TASK-3889: never two avatars in memory at once.
 *
 * Leaving the avatar page and coming back used to read the whole model again
 * while the last one was still waiting to be collected, so every return added
 * a copy until a phone killed the page. A load for the viewer therefore:
 *   - waits for any earlier load nobody wants any more to stop and let go;
 *   - is given up, and its memory freed, if the viewer closed while it ran.
 * A model that reached the screen is freed by the component that showed it.
 */
interface OpenLoad { url: string; abort: AbortController; done: Promise<unknown>; replaced: boolean; forget: () => void }

/** How many open viewers show each model. */
const wanted = new Map<string, number>();
const running = new Set<OpenLoad>();

/** A viewer shows this model. Returns what to call when it no longer does. */
export function wantModel(url: string): () => void {
  wanted.set(url, (wanted.get(url) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (wanted.get(url) ?? 1) - 1;
    if (left > 0) wanted.set(url, left);
    else wanted.delete(url);
  };
}

const unwanted = (load: OpenLoad) => load.replaced || !wanted.has(load.url);

/** Stop a load now; if its viewer comes back it starts afresh. */
function giveUp(load: OpenLoad): void {
  if (!load.replaced) load.forget();
  load.replaced = true;
  load.abort.abort();
}

export interface ModelLoadSteps<T> {
  read: (signal: AbortSignal) => Promise<Blob>;
  parse: (file: Blob) => Promise<T>;
  free: (model: T) => void;
  /** Forget the load, so the next viewer starts a new one. */
  forget: () => void;
}

/** Load a model for the viewer, one at a time. Rejects if it was given up. */
export function openForViewer<T>(url: string, steps: ModelLoadSteps<T>): Promise<T> {
  // A second load of the same file means the first was given up (Try again).
  for (const load of running) if (load.url === url) load.replaced = true;
  const load: OpenLoad = { url, abort: new AbortController(), done: Promise.resolve(), replaced: false, forget: steps.forget };
  const run = async (): Promise<T> => {
    // The viewer says what it wants just after it starts drawing.
    await new Promise((resolve) => setTimeout(resolve));
    const earlier = [...running].filter((other) => other !== load && unwanted(other));
    for (const other of earlier) giveUp(other);
    await Promise.all(earlier.map((other) => other.done.catch(() => undefined)));
    const file = await steps.read(load.abort.signal);
    load.abort.signal.throwIfAborted();
    const model = await steps.parse(file);
    if (!unwanted(load)) return model;
    steps.free(model);
    if (!load.replaced) steps.forget();
    throw new DOMException("The avatar was closed while it loaded", "AbortError");
  };
  load.done = run().finally(() => running.delete(load));
  running.add(load);
  return load.done as Promise<T>;
}
