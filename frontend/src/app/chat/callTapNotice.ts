import { callStartNote } from "../callAudioDiagnostics";
import { callTapBlockedBy } from "../dictation/dictationTapGuard";
import { notify } from "../../lib/notifications/notify";

const REASONS = {
  dictating: "Dictation is on. Tap the mic to stop it, then call.",
  "mic-tap": "Tap again to call.",
} as const;

/** Say why a tap on a call button didn't start a call. One notice at a time. */
export function sayCallBlocked(reason: string): void {
  notify.info(reason, { source: "voice", dedupeKey: "call-tap-blocked", replace: true });
}

/** True when this tap was probably meant for the dictation mic beside it (TASK-3100), and says so. */
export function refuseMissedMicTap(by: string, bot: string | null, dictating: string = REASONS.dictating): boolean {
  const blocked = callTapBlockedBy();
  if (!blocked) return false;
  callStartNote(by, { blocked, bot });
  sayCallBlocked(blocked === "dictating" ? dictating : REASONS[blocked]);
  return true;
}
