import { afterPaint } from "@/lib/afterPaint";
import { DESKTOP_AVATAR } from "@/lib/desktopMode";
import { useVoiceCallControls } from "../voiceCallControls";
import { refuseMissedMicTap } from "./callTapNotice";
import { useAvatarPreCall } from "./preCall";

/**
 * Starts a call with a chat's bot, from the call button or the /call command.
 * `startPressed` is set at once, to show the tap before the start's own work
 * holds up the screen, and so a bot picked meanwhile knows a call is coming.
 */
export function startCall(botId: string | null, by: string): void {
  if (refuseMissedMicTap(by, botId)) return;
  // The avatar window has no chat menu, so its call button opens the pre-call view.
  if (DESKTOP_AVATAR && botId) return useAvatarPreCall.setState({ bot: botId });
  useVoiceCallControls.setState({ startPressed: true });
  afterPaint(() => startWithTransition(() => {
    useVoiceCallControls.setState({ startPressed: false });
    useVoiceCallControls.getState().requestStart(botId, by);
  }));
}

/** The phone button grows into the capsule where the browser supports view transitions. */
function startWithTransition(start: () => void) {
  type Transition = { ready?: Promise<unknown>; finished?: Promise<unknown>; updateCallbackDone?: Promise<unknown> };
  const doc = document as Document & { startViewTransition?: (cb: () => void) => Transition | undefined };
  if (typeof doc.startViewTransition !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    start();
    return;
  }
  // The browser skips or aborts the animation when another transition runs, the tab is hidden
  // or the DOM changes underneath it; that only loses the animation, never the call.
  let started = false;
  const run = () => {
    if (started) return;
    started = true;
    start();
  };
  let transition: Transition | undefined;
  try {
    transition = doc.startViewTransition(run);
  } catch {
    run();
    return;
  }
  const ignore = () => {};
  transition?.ready?.catch(ignore);
  transition?.finished?.catch(ignore);
  transition?.updateCallbackDone?.catch(run);
}
