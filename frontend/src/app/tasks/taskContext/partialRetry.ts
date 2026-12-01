/**
 * One automatic re-fetch for a partial task conversation context (TASK-1616 F5).
 *
 * The server gives each upstream call a short timeout, so a cold first load
 * can come back `partial` while the same request a few seconds later is
 * complete. Re-fetch once after a short delay; if that is still partial, stop
 * and leave it to the Retry button so a down upstream isn't polled.
 */

export const PARTIAL_RETRY_DELAY_MS = 2_000;

/** `refetchInterval` value: the delay for the one retry, or false. */
export function partialRetryDelay(
  data: { partial?: boolean } | undefined,
  dataUpdateCount: number,
): number | false {
  return data?.partial === true && dataUpdateCount === 1 ? PARTIAL_RETRY_DELAY_MS : false;
}
