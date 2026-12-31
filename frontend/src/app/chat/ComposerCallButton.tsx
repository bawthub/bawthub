/**
 * TASK-2428: start or end a voice call from the chat composer. The call runs
 * in the app-shell engine. TASK-3046: while it is live, the button grows into
 * the call capsule (Mute, time and menu, End).
 */
import { useState } from "react";
import { Loader2, Phone } from "lucide-react";
import { useVoiceCallControls } from "../voiceCallControls";
import { COMPOSER_ICON_BUTTON } from "./composerRowStyles";
import { callStopNote } from "../callAudioDiagnostics";
import { sayCallBlocked } from "./callTapNotice";
import { CallCapsule } from "./CallCapsule";
import { hangUpCall } from "../callHangUp";
import { startCall } from "./startCall";

export function ComposerCallButtonView({ inCall, starting, blocked = null, onPress }: { inCall: boolean; starting: boolean; blocked?: string | null; onPress: () => void }) {
  const label = inCall ? "End call" : starting ? "Starting call…" : blocked ?? "Start voice call";
  const refused = !!blocked && !inCall && !starting;

  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPress}
      disabled={starting && !inCall}
      // Dimmed but tappable: a tap says why it can't call now.
      aria-disabled={refused || undefined}
      aria-label={label}
      aria-pressed={inCall}
      title={label}
      // TASK-3100: a gap from the dictation mic beside it, so a mic tap can't land here.
      className={`${COMPOSER_ICON_BUTTON} ml-1.5 ${inCall ? "!text-emerald-200 bg-emerald-400/15" : ""} ${refused ? "opacity-40" : ""}`}
    >
      {starting && !inCall ? <Loader2 aria-hidden="true" className="h-[17px] w-[17px] animate-spin" /> : <Phone aria-hidden="true" className="h-[17px] w-[17px]" />}
    </button>
  );
}

/** One chat's call as its controls show it; `cannotCall` says why a new one can't start. */
export function useChatCall(botId: string | null, blocked: string | null) {
  // This chat's call keeps its place while it ends.
  const ending = useVoiceCallControls((s) => (s.ending && (!botId || s.ending.controls.callBot === botId) ? s.ending : null));
  const live = useVoiceCallControls((s) => s.controls);
  const startRequested = useVoiceCallControls((s) => s.startRequested);
  const requestedBot = useVoiceCallControls((s) => s.requestedBot);
  const controls = ending?.controls ?? live;
  // Another pane's call doesn't make this pane's button read as "in call".
  const mine = !botId || !controls?.callBot || controls.callBot === botId;
  const inCall = !!controls?.inCall && mine;
  return {
    ending, controls, inCall,
    // Any pending start (from any pane) shows as starting and blocks a second
    // request; requestStart is also first-wins in the store.
    starting: startRequested || (!!controls?.isStarting && mine),
    // A call on another pane's bot: this pane can't start one, and hang-up
    // lives on the floating bar (which falls back here if that pane closes).
    cannotCall: controls?.inCall && !mine ? "You're already in a call in another chat." : blocked,
    shown: inCall || (mine && !!controls?.isStarting) || (startRequested && requestedBot === botId),
  };
}

export default function ComposerCallButton({ botId = null, blocked = null }: {
  botId?: string | null;
  /** Why a call can't start in this chat now; a call already running keeps its controls. */
  blocked?: string | null;
}) {
  const { ending, controls, inCall, cannotCall, shown, ...call } = useChatCall(botId, blocked);
  /** Shows the tap before the start's own work, and the browser's snapshot for it, hold up the screen. */
  const [pressed, setPressed] = useState(false);
  const starting = pressed || call.starting;
  if (controls && botId && shown) return <CallCapsule controls={controls} />;
  return (
    <ComposerCallButtonView
      inCall={inCall}
      starting={starting}
      blocked={cannotCall}
      onPress={() => {
        if (ending) return;
        if (inCall) {
          callStopNote("composer-button");
          hangUpCall();
        } else if (cannotCall) {
          sayCallBlocked(cannotCall);
        } else if (!starting) {
          startCall(botId, "composer-button", setPressed);
        }
      }}
    />
  );
}
