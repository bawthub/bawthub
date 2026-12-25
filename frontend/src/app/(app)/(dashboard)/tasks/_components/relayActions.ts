/**
 * Network actions behind Relay action cards (task dispatch, idle directive).
 * Each resolves to a result instead of throwing so the card can keep itself
 * (and the user's input) on screen and show the failure.
 */

export type RelayActionResult = { ok: true } | { ok: false; error: string };

type FetchLike = typeof fetch;

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Send an idle-bot directive as a chat turn. */
export async function sendRelayDirective(
  { botId, userId, content }: { botId: string; userId: string; content: string },
  fetchImpl: FetchLike = fetch,
): Promise<RelayActionResult> {
  try {
    const res = await fetchImpl("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content }], botId, user: userId }),
    });
    if (!res.ok) return { ok: false, error: `Failed to send directive (${res.status})` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err, "Failed to send directive") };
  }
}

/** Run a task dispatch call, converting a throw into a result. */
export async function runRelayDispatch(dispatch: () => Promise<unknown>): Promise<RelayActionResult> {
  try {
    await dispatch();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err, "Dispatch failed") };
  }
}
