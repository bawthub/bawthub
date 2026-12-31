/** The phone's own test that it reaches BawtHub without home Wi-Fi (TASK-4777). */
const TRY_FOR_MS = 60_000;
const ONE_TRY_MS = 8_000;
const BETWEEN_MS = 2_000;

export type PhoneTestResult = "passed" | "failed" | "on-wifi" | "cancelled";

/** Android says which network is in use; an iPhone doesn't, so there the person's word counts. */
export function onWifi(): boolean {
  const connection = (navigator as { connection?: { type?: string } }).connection;
  return connection?.type === "wifi";
}

/**
 * Sends `reach` until one gets through. A new approval takes a while to arrive,
 * and a phone that just changed networks loses its first tries.
 */
export async function testFromPhone(reach: (signal: AbortSignal) => Promise<void>, cancel: AbortSignal, {
  wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); }), now = Date.now, wifi = onWifi,
} = {}): Promise<PhoneTestResult> {
  const until = now() + TRY_FOR_MS;
  while (!cancel.aborted) {
    if (wifi()) return "on-wifi";
    // Not AbortSignal.any: iPhones before iOS 17.4 don't have it.
    const one = new AbortController();
    const stop = () => one.abort();
    const timer = setTimeout(stop, ONE_TRY_MS);
    cancel.addEventListener("abort", stop);
    try {
      await reach(one.signal);
      return "passed";
    } catch {
      if (cancel.aborted) break;
      if (now() >= until) return "failed";
      await wait(BETWEEN_MS);
    } finally {
      clearTimeout(timer);
      cancel.removeEventListener("abort", stop);
    }
  }
  return "cancelled";
}
