/**
 * TASK-2428: start or end a voice call from the chat composer. The call runs
 * in the app-shell engine. TASK-3046: while it is live, the button grows into
 * the call capsule (Mute, time and menu, End).
 */
import { Loader2, Phone } from "lucide-react";
import { useVoiceCallControls } from "../voiceCallControls";
import { callStopNote } from "../callAudioDiagnostics";
import { CallCapsule } from "./CallCapsule";
import { callComposerKeepOnHangUp } from "../callComposer";

export function ComposerCallButtonView({ inCall, starting, busy = false, onPress }: { inCall: boolean; starting: boolean; busy?: boolean; onPress: () => void }) {
  const label = inCall ? "End call" : starting ? "Starting call…" : busy ? "A call is active in another chat" : "Start voice call";

  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPress}
      disabled={(starting || busy) && !inCall}
      aria-label={label}
      aria-pressed={inCall}
      title={label}
      className={`flex w-9 h-9 rounded-full border items-center justify-center transition-colors flex-shrink-0 ${
        inCall
          ? "border-emerald-400/40 bg-emerald-400/15 text-emerald-200 hover:bg-emerald-400/25"
          : "border-white/15 bg-white/10 hover:bg-white/15 text-white/85 disabled:text-white/60"
      }`}
    >
      {starting && !inCall ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Phone aria-hidden="true" className="h-4 w-4" />}
    </button>
  );
}

export default function ComposerCallButton({ botId }: { botId?: string | null }) {
  const controls = useVoiceCallControls((s) => s.controls);
  const startRequested = useVoiceCallControls((s) => s.startRequested);
  const requestStart = useVoiceCallControls((s) => s.requestStart);
  // Another pane's call doesn't make this pane's button read as "in call".
  const mine = !botId || !controls?.callBot || controls.callBot === botId;
  const inCall = !!controls?.inCall && mine;
  // Any pending start (from any pane) shows as starting and blocks a second
  // request; requestStart is also first-wins in the store.
  const starting = startRequested || (!!controls?.isStarting && mine);
  // A call on another pane's bot: this pane can't start one, and hang-up
  // lives on the floating bar (which falls back here if that pane closes).
  const busyElsewhere = !!controls?.inCall && !mine;
  const requestedBot = useVoiceCallControls((s) => s.requestedBot);
  const live = inCall || (mine && !!controls?.isStarting) || (startRequested && requestedBot === botId);
  if (controls && botId && live) return <CallCapsule controls={controls} />;
  return (
    <ComposerCallButtonView
      inCall={inCall}
      starting={starting}
      busy={busyElsewhere}
      onPress={() => {
        if (inCall) {
          callStopNote("composer-button");
          callComposerKeepOnHangUp();
          controls?.toggleCall();
        } else if (!starting && !controls?.inCall) startWithTransition(() => requestStart(botId ?? null));
      }}
    />
  );
}

/** The phone button grows into the capsule where the browser supports view transitions. */
function startWithTransition(start: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (typeof doc.startViewTransition === "function" && !matchMedia("(prefers-reduced-motion: reduce)").matches) doc.startViewTransition(start);
  else start();
}
