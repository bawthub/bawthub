/**
 * TASK-4539: End answers the tap at once. The call shows as ending, and the
 * bot's voice and the mic stop, before the slow part of hanging up begins.
 *
 * The Call button appears where End was, so the ended call stays there for a
 * moment: a second tap meant for End can't call back. That goes for a call that
 * ends any other way too (it dropped, or was hung up on the phone).
 */
import { afterPaint } from "@/lib/afterPaint";
import { notify } from "@/lib/notifications/notify";
import { callComposerKeepOnHangUp } from "./callComposer";
import { useVoiceCallControls, type EndingCall } from "./voiceCallControls";

/** From the tap, or from the end of a call nobody tapped. Repeat taps came up to 1.1 s after the first. */
export const ENDED_SHOWS_MS = 1500;
/** "Ended" shows at least this long, however slow hanging up was. */
const ENDED_AT_LEAST_MS = 400;
/** Still on after this: say so, and let End be tapped again. */
export const HANG_UP_STUCK_MS = 5000;

const store = useVoiceCallControls;
const inCall = () => !!store.getState().controls?.inCall;
/** This call, still ending: not over, and no other took its place. */
const stillEnding = (ending: EndingCall) => store.getState().ending === ending && inCall();
/** The "didn't hang up" notice. It goes with its call: over the next one, "Tap End" would end the wrong call. */
let failedNotice: string | null = null;

/** Hang up from one of the call's own buttons. Does nothing while that is under way. */
export function hangUpCall(): void {
  const { controls, ending: before } = store.getState();
  if (before || !controls?.inCall) return;
  const ending: EndingCall = { controls, over: false, tappedAt: Date.now() };
  store.setState({ ending });
  try { controls.silence?.(); } catch (error) { console.warn("[voice] Couldn't silence the call", error); }
  const hangUp = () => {
    if (!stillEnding(ending)) return;
    try { store.getState().controls?.hangUp(); } catch (error) { console.warn("[voice] Hang-up failed", error); }
  };
  afterPaint(() => {
    if (!stillEnding(ending)) return;
    try { callComposerKeepOnHangUp(); } catch (error) { console.warn("[voice] Couldn't keep the unsent words", error); }
    hangUp();
  });
  setTimeout(hangUp, ENDED_SHOWS_MS);
  setTimeout(() => {
    if (!stillEnding(ending)) return;
    // A call another window runs has no `silence`, and its mic is still on.
    store.setState({ ending: null, hangUpFailed: !!controls.silence });
    failedNotice = notify.error("The call didn't hang up. Tap End to try again.", { source: "voice", dedupeKey: "hang-up-failed" });
  }, HANG_UP_STUCK_MS);
}

store.subscribe((_, before) => {
  const { controls, startRequested, ending } = store.getState();
  if (failedNotice && !controls?.inCall) {
    notify.dismiss(failedNotice);
    failedNotice = null;
  }
  if (store.getState().hangUpFailed && !controls?.inCall) store.setState({ hangUpFailed: false });
  const live = startRequested || !!controls?.inCall || !!controls?.isStarting;
  if (ending?.over) {
    if (live) store.setState({ ending: null }); // the next call began
    return;
  }
  if (live || !before.controls?.inCall) return;
  const over: EndingCall = { ...(ending ?? { controls: before.controls }), over: true };
  store.setState({ ending: over });
  const tapped = over.tappedAt === undefined ? ENDED_SHOWS_MS : over.tappedAt + ENDED_SHOWS_MS - Date.now();
  setTimeout(() => {
    if (store.getState().ending === over) store.setState({ ending: null });
  }, Math.max(ENDED_AT_LEAST_MS, tapped));
});
