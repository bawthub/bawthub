/**
 * For reads that can overlap: each call to the gate starts a read and
 * returns `isCurrent`, which stays true only until a newer read starts.
 * Apply a result only while it is current, so a slow older answer can't
 * overwrite a newer one.
 */
export function createLatestGate(): () => () => boolean {
  let latest = 0;
  return () => {
    const mine = ++latest;
    return () => mine === latest;
  };
}
