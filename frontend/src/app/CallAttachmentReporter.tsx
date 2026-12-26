/** TASK-3867: keeps the live call told what is in its bot's message box here. Renders nothing. */
import { useEffect } from "react";
import { isAgentBot, useBots } from "@/lib/useBots";
import { startCallAttachments } from "./callAttachments";
import { sendsInlineAttachments } from "./chat/stream/privateAttachments";
import { useAppStore } from "@/lib/useAppStore";
import { useVoiceCallControls } from "./voiceCallControls";

export default function CallAttachmentReporter() {
  const bot = useVoiceCallControls((s) => (s.controls?.inCall ? s.controls.callBot : null));
  // Null until the call can take reports; new for each call, so a call that
  // moved to another window hears about the box again.
  const session = useVoiceCallControls((s) => s.controls?.callSession ?? null);
  return bot && session ? <Reporter key={session} bot={bot} /> : null;
}

function Reporter({ bot }: { bot: string }) {
  const userId = useAppStore((s) => s.selectedUser);
  const { bots, isLoading } = useBots();
  const record = bots.find((b) => b.slug === bot);
  const inline = sendsInlineAttachments(record);
  const isAgent = isAgentBot(record);
  const known = Boolean(record) || !isLoading;
  useEffect(() => {
    if (!known) return;
    return startCallAttachments({
      bot, userId, inline, isAgent,
      send: (report) => { useVoiceCallControls.getState().controls?.sendAttachment?.(report); },
    });
  }, [bot, userId, inline, isAgent, known]);
  return null;
}
