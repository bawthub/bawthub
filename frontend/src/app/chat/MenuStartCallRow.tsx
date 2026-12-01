import { Phone } from "lucide-react";
import { useVoiceCallControls } from "../voiceCallControls";
import { MenuActionRow } from "./ComposerMenuSections";

/**
 * Start a voice call from the menu's Voice section (on phones it is the only
 * start control; TASK-2428). TASK-2616: once this chat is in a call the row
 * goes away; ending the call lives on the call bar.
 */
export function MenuStartCallRow({ botId, onClose }: {
  /** Pane bot the call binds to (split screen). */
  botId?: string | null;
  onClose: () => void;
}) {
  const { controls, startRequested, requestStart } = useVoiceCallControls();
  const inCall = !!controls?.inCall && (!botId || !controls.callBot || controls.callBot === botId);
  if (inCall) return null;
  const starting = startRequested || !!controls?.isStarting;
  const busy = !!controls?.inCall;
  return (
    <MenuActionRow
      icon={Phone}
      iconClassName="text-emerald-300"
      label={starting ? "Starting call…" : busy ? "Call in another chat" : "Start voice call"}
      title={busy ? "A call is active in another chat" : "Start a voice call"}
      disabled={starting || busy}
      onClick={() => { onClose(); requestStart(botId ?? null); }}
    />
  );
}
