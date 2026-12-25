import { Phone, RefreshCw, Settings2 } from "lucide-react";
import { useVoiceCallControls } from "../voiceCallControls";
import { callStopNote } from "../callAudioDiagnostics";
import { callComposerKeepOnHangUp } from "../callComposer";
import { useEndTapGuard } from "./endTapGuard";

const BUTTON =
  "inline-flex min-h-11 min-w-0 flex-1 basis-0 items-center justify-center gap-2 rounded-lg border border-sky-300/15 bg-sky-400/[0.07] px-3 text-caption font-medium text-sky-100/85 transition-colors hover:border-sky-300/30 hover:bg-sky-400/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-45";

/**
 * TASK-2804: the bar at the bottom of the composer menu. TASK-3131: it sits
 * under the quick tiles only (Call is in the message box). TASK-3149: Settings
 * sits beside Refresh as a second equal button. Refresh reloads the chat from
 * the database; Settings expands the full settings menu; Call starts a call
 * with this pane's bot, or ends this chat's call.
 */
export function ComposerMenuCallBar({ botId, showCall, refreshing, onRefresh, onClose, onSettings }: {
  /** Pane bot the call binds to (split screen). */
  botId?: string | null;
  showCall: boolean;
  refreshing: boolean;
  /** Absent where there is no chat to reload; the button is then hidden. */
  onRefresh?: () => void;
  onClose: () => void;
  /** Expands the full settings menu; the menu stays open. */
  onSettings?: () => void;
}) {
  const { controls, startRequested, requestStart } = useVoiceCallControls();
  const inCall = !!controls?.inCall && (!botId || !controls.callBot || controls.callBot === botId);
  const starting = !inCall && (startRequested || !!controls?.isStarting);
  const busy = !inCall && !!controls?.inCall;
  const { ref: endRef, check: checkEndTap } = useEndTapGuard<HTMLButtonElement>(inCall);
  return (
    <div className="sticky bottom-0 z-10 flex items-stretch gap-2 border-t border-white/10 bg-slate-950/90 px-2 py-2 backdrop-blur-md">
      {onRefresh && <button type="button" disabled={refreshing} className={BUTTON} title="Reload chat from database"
        onClick={() => { onClose(); onRefresh(); }}>
        <RefreshCw aria-hidden="true" className={`h-4 w-4 text-sky-300 ${refreshing ? "animate-spin" : ""}`} />
        Refresh
      </button>}
      {onSettings && <button type="button" className={BUTTON} title="Model, voice, display and debug settings"
        onClick={onSettings}>
        <Settings2 aria-hidden="true" className="h-4 w-4 text-slate-300" />
        Settings
      </button>}
      {showCall && <button ref={endRef} type="button" disabled={starting || busy} className={BUTTON}
        title={inCall ? "End the voice call" : busy ? "A call is active in another chat" : "Start a voice call"}
        onClick={(e) => {
          const { blocked, note } = inCall ? checkEndTap(e.detail) : { blocked: null, note: {} };
          if (blocked) return callStopNote("menu-ignored", { blocked, ...note });
          onClose();
          if (inCall) { callStopNote("menu", note); callComposerKeepOnHangUp(); controls?.toggleCall(); }
          else requestStart(botId ?? null, "composer-menu");
        }}>
        <Phone aria-hidden="true" className={`h-4 w-4 ${inCall ? "text-rose-300" : "text-emerald-300"}`} />
        {inCall ? "End call" : starting ? "Starting call…" : busy ? "Call in another chat" : "Call"}
      </button>}
    </div>
  );
}
