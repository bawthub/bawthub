/** How the server's stored reason opens when it had to close a turn it lost
 * track of. The rest is a code for logs and turn details, never for a chat. */
const LOST_TURN = "Incomplete turn recovery:";

const CUT_OFF = "This reply was cut off before it finished.";

const isLostTurn = (errorText: string | null | undefined) => !!errorText?.trim().startsWith(LOST_TURN);

/** A failed turn's stored `error_text` in words for the person, "" without one. */
export function turnErrorText(errorText: string | null | undefined): string {
  return isLostTurn(errorText) ? CUT_OFF : (errorText || "").trim();
}

/** The note under a failed reply. The bot may be started again on its own (a
 * delivery retry, a chain check), which isn't decided yet when the turn ends,
 * so the advice has to hold either way. */
export function failedTurnNote(errorText: string | null | undefined): string {
  const reason = turnErrorText(errorText).replace(/\.+$/, "");
  const what = isLostTurn(errorText) ? CUT_OFF : `Turn failed${reason ? ` — ${reason}` : ""}.`;
  return `⚠️ ${what} If the bot doesn't start again by itself, say "continue".`;
}
