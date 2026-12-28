"use client";

import { useState } from "react";
import { Smartphone } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { phoneAddress, PHONE_ACCESS_COMMAND } from "@/app/(app)/(dashboard)/tools/settings/updates/updatesView";
import { useUpdatesView } from "@/app/(app)/(dashboard)/tools/settings/updates/useUpdatesView";
import { useInjectUserPrefix } from "@/app/chat/chatPreferences";
import { sendDirectMessage } from "@/app/chat/directMessage/sendDirectMessage";
import { useChatStreamActions } from "@/app/chat/stream/chatStreamActions";
import { sendsInlineAttachments } from "@/app/chat/stream/privateAttachments";
import { useIsWide, useSplitView } from "@/app/chat/useSplitView";
import { useViewerAuthor } from "@/app/chat/useViewerAuthor";
import { STREAMING_VOICE_PREF_KEY } from "@/app/chat/voice/voicePrefs";
import { notify } from "@/lib/notifications/notify";
import { usePreference } from "@/lib/preferences";
import { useAppStore } from "@/lib/useAppStore";
import { isAgentBot, type BotRecord } from "@/lib/useBots";
import { busyClick } from "@/lib/pressFeedback";
import { declinePhone } from "./reportStore";
import { CARD, PRIMARY, SECONDARY } from "./styles";

/** The viewer's message to the bot, with what the Phone app page tells them, so both say the same. */
export function phoneHelpRequest(address: string | null | undefined): string {
  const ask = "Help me get your reports on my phone.";
  if (address) return `${ask} The Phone app page says to open ${address} on it.`;
  if (address === undefined) return ask;
  return `${ask} The Phone app page says my phone can’t open this BawtHub yet, and to run this on the BawtHub computer first: \`${PHONE_ACCESS_COMMAND}\``;
}

/** Offers the phone app once there is a report worth having on it. Asked once. */
export default function PhoneOffer({ bot, declined }: { bot: BotRecord; declined: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const userId = useAppStore((state) => state.selectedUser) || null;
  const viewerAuthor = useViewerAuthor(userId);
  const [injectUserPrefix] = useInjectUserPrefix();
  const [ttsByBot] = usePreference<Record<string, boolean>>(STREAMING_VOICE_PREF_KEY, {});
  const chatStream = useChatStreamActions();
  const updates = useUpdatesView();
  const wide = useIsWide();
  const navigate = useNavigate();
  const setUp = () => {
    void sendDirectMessage({
      recipient: { ...bot, isAgent: isAgentBot(bot), isPrivate: sendsInlineAttachments(bot) },
      body: phoneHelpRequest(phoneAddress(updates.data, window.location.origin)),
      userId, viewerAuthor, injectUserPrefix, ttsMode: ttsByBot[bot.slug] ?? false, chatStream,
    }).then((result) => { if (!result.ok) notify.error(result.message, { source: "Start" }); });
    // The bot's chat stays beside the page. With no room for both, the chat is where the help is.
    if (wide) useSplitView.getState().setPinnedBot(bot.slug);
    navigate(wide ? "/settings/phone-app" : `/chat/${encodeURIComponent(bot.slug)}`);
  };
  const answer = async (no: boolean) => {
    setError(null);
    try {
      await declinePhone(bot.slug, no);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t save that. Try again.");
    }
  };
  return (
    <section aria-label="Phone app" className={`${CARD} px-4 py-4 sm:px-5`}>
      {declined ? (
        <p role="status" className="flex min-h-11 flex-wrap items-center gap-x-3 text-body text-white/65">
          <span>OK, you won’t be asked again. It’s in Settings › Phone app if you want it later.</span>
          <button type="button" className="min-h-11 font-semibold text-cyan-300 hover:underline" onClick={(event) => busyClick(event, () => answer(false))}>Undo</button>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-3.5">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-cyan-300/20 bg-cyan-300/10 text-cyan-200">
            <Smartphone className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 basis-[200px]">
            <h2 className="text-reading font-semibold text-white/90">Get tomorrow’s report on your phone</h2>
            <p className="mt-0.5 text-body leading-6 text-white/65">Free, about 5 minutes. {bot.name} walks you through it.</p>
          </div>
          <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
            <button type="button" className={PRIMARY} onClick={setUp}>Set it up</button>
            <button type="button" className={SECONDARY} onClick={(event) => busyClick(event, () => answer(true))}>No thanks</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-body text-amber-100/85">{error}</p>}
    </section>
  );
}
