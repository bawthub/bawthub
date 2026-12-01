/**
 * Caps concurrent diff-content requests for a continuous diff document.
 * Higher priority jobs (jump targets, visible sections) start first; aborted
 * jobs leave the queue without ever starting.
 */

type Job = {
  start: () => void;
  priority: number;
  seq: number;
  signal?: AbortSignal;
  onAbort?: () => void;
};

export type FetchLimiter = {
  run<T>(task: () => Promise<T>, options?: { priority?: number; signal?: AbortSignal }): Promise<T>;
  readonly active: number;
  readonly queued: number;
  readonly maxConcurrent: number;
};

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

export function createFetchLimiter(maxConcurrent = 4): FetchLimiter {
  let active = 0;
  let seq = 0;
  const queue: Job[] = [];

  const pump = () => {
    while (active < maxConcurrent && queue.length > 0) {
      queue.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
      const job = queue.shift()!;
      if (job.onAbort) job.signal?.removeEventListener("abort", job.onAbort);
      job.start();
    }
  };

  return {
    get active() { return active; },
    get queued() { return queue.length; },
    maxConcurrent,
    run<T>(task: () => Promise<T>, options: { priority?: number; signal?: AbortSignal } = {}) {
      return new Promise<T>((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(abortError());
          return;
        }
        const job: Job = {
          priority: options.priority ?? 0,
          seq: seq++,
          signal: options.signal,
          start: () => {
            active += 1;
            task().then(resolve, reject).finally(() => {
              active -= 1;
              pump();
            });
          },
        };
        if (options.signal) {
          job.onAbort = () => {
            const index = queue.indexOf(job);
            if (index >= 0) queue.splice(index, 1);
            reject(abortError());
          };
          options.signal.addEventListener("abort", job.onAbort, { once: true });
        }
        queue.push(job);
        pump();
      });
    },
  };
}
