import { useVoiceCallControls } from "../voiceCallControls";
import { createEarconPlayer, prepareEarcons, type Earcon } from "./earcons";

/**
 * TASK-4101: sounds for the call this window runs, in a browser and in the
 * phone app. The call's other window on this computer (TASK-3794) only shows
 * it, so it stays silent, and a call moving between the two makes no sound.
 */
export function connectCallSounds(play?: (e: Earcon) => (() => void) | void): () => void {
  const player = createEarconPlayer(play);
  /** The call moves here from the other window, or is called again another way: it already connected. */
  let moved = false;
  let was: "off" | "starting" | "dialling" | "on" = "off";
  let queued = false;
  let stopped = false;
  const sync = () => {
    queued = false;
    if (stopped) return;
    const s = useVoiceCallControls.getState();
    if (s.remoteControls) {
      moved = false;
      was = "off";
      player.update({ inCall: false, isStarting: false, phase: null }, true);
      return;
    }
    const local = s.localControls;
    // It is a call once its socket opens; until then it is still dialling.
    const now = local?.inCall ? (s.callConnected ? "on" : "dialling") : local?.isStarting ? "starting" : "off";
    if (s.resume?.seconds) moved = true;
    if (now !== "off" && was === "off") prepareEarcons();
    // Hanging up to call again another way isn't an end; hanging up before it connected is no failure either.
    const silent = (moved && now === "on") || (!!s.movingCall && now !== "on") || (was === "dialling" && now === "off" && !s.callError);
    if (now === "on" || (now === "off" && !s.resume)) moved = false;
    was = now;
    player.update({
      inCall: now === "on",
      isStarting: now === "starting" || now === "dialling",
      phase: local?.conversationPhase ?? null,
      failed: Boolean(s.callError),
      botSpeaking: s.botSpeaking,
      turnFailed: s.turnFailed,
      heard: s.liveUserText,
    }, silent);
  };
  // Once per burst: a call handing over passes through "no call" on the way.
  const off = useVoiceCallControls.subscribe(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(sync);
  });
  return () => {
    stopped = true;
    off();
    player.stop();
  };
}
