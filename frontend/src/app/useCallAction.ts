import { useVoiceCallControls } from "./voiceCallControls";
import { callStopNote } from "./callAudioDiagnostics";
import { hangUpCall } from "./callHangUp";
import { useEndTapGuard } from "@/lib/endTapGuard";

/**
 * A menu's Call item for one bot: starts a call with it, or ends the one it is
 * in. `startSource` and `endSource` name the item in the call log. Put `ref` on
 * the button: it tells a tap meant for End from one that only landed there.
 */
export function useCallAction({ botId, startSource, endSource, onClose }: {
  /** Null takes any call as this chat's. */
  botId: string | null;
  startSource: string;
  endSource: string;
  /** Closes the menu, just before the call starts or ends. */
  onClose: () => void;
}) {
  const inCall = useVoiceCallControls(({ controls: c }) => !!c?.inCall && (!botId || !c.callBot || c.callBot === botId));
  const busy = useVoiceCallControls((s) => !!s.controls?.inCall) && !inCall;
  const starting = useVoiceCallControls((s) => s.startRequested || !!s.controls?.isStarting) && !inCall;
  const ending = useVoiceCallControls((s) => s.ending);
  const requestStart = useVoiceCallControls((s) => s.requestStart);
  const { ref, check } = useEndTapGuard<HTMLButtonElement>(inCall);
  return {
    ref,
    inCall,
    disabled: starting || busy || !!ending,
    label: ending ? (ending.over ? "Call ended" : "Ending call…") : inCall ? "End call" : starting ? "Starting call…" : busy ? "Call in another chat" : "Call",
    title: inCall ? "End the voice call" : busy ? "A call is active in another chat" : "Start a voice call",
    onClick: (e: { detail: number }) => {
      const { blocked, note } = inCall ? check(e.detail) : { blocked: null, note: {} };
      if (blocked) return callStopNote(`${endSource}-ignored`, { blocked, ...note });
      onClose();
      if (inCall) { callStopNote(endSource, note); hangUpCall(); }
      else requestStart(botId, startSource);
    },
  };
}
