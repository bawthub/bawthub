/**
 * TASK-3978: keeps one page's saves in the order they were made.
 *
 * A closing page can't wait for a save already on its way, so it sends the next
 * one alongside, and either can arrive or finish first. Each batch is stamped
 * `<page>:<number>`; a key already written by a later batch of the same page is
 * skipped. Writes for one user run one at a time, so the check can't be raced.
 * Kept in memory: the overlap lasts seconds and one process serves these routes.
 */
const REMEMBER_MS = 10 * 60_000;

const running = new Map<string, Promise<unknown>>();
/** The latest batch that wrote each user, page and key, oldest write first. */
const written = new Map<string, { batch: number; at: number }>();

function parseStamp(stamp: string | undefined): { page: string; batch: number } | null {
  const match = /^([\w-]{1,64}):(\d{1,15})$/.exec(stamp ?? "");
  return match ? { page: match[1], batch: Number(match[2]) } : null;
}

/** Run `write` with the keys no later batch has written; without a stamp, with all of them. */
export function writeInOrder(
  user: string, stamp: string | undefined, keys: string[], write: (keys: string[]) => Promise<unknown>,
): Promise<void> {
  const from = parseStamp(stamp);
  const id = (key: string) => JSON.stringify([user, from?.page, key]);
  const run = async () => {
    const fresh = from ? keys.filter((key) => (written.get(id(key))?.batch ?? -1) < from.batch) : keys;
    if (!fresh.length) return;
    await write(fresh);
    if (!from) return;
    const at = Date.now();
    for (const key of fresh) {
      written.delete(id(key));
      written.set(id(key), { batch: from.batch, at });
    }
    for (const [old, entry] of written) {
      if (at - entry.at < REMEMBER_MS) break;
      written.delete(old);
    }
  };
  const result = (running.get(user) ?? Promise.resolve()).then(run);
  const tail = result.catch(() => {}).then(() => { if (running.get(user) === tail) running.delete(user); });
  running.set(user, tail);
  return result;
}
