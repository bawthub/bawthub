/**
 * `entries` without its oldest ones past `max`; the same object when it fits.
 * `keep` marks entries that must stay however old they are.
 */
export function capEntries<T>(entries: Record<string, T>, max: number, keep?: (value: T) => boolean): Record<string, T> {
  const keys = Object.keys(entries);
  let excess = keys.length - max;
  if (excess <= 0) return entries;
  const next = { ...entries };
  for (const key of keys) {
    if (excess <= 0) break;
    if (keep?.(entries[key])) continue;
    delete next[key];
    excess--;
  }
  return next;
}
