/**
 * TASK-3047: the call's card in the pop-out window (TASK-2871/3048), and the
 * placement rule shared with the in-page top-bar pill (CallTopBarPill). One
 * rule: while the composer of the call's chat is visible, the call lives there
 * (TASK-3046 capsule, TASK-3044 live message). Anywhere else the call shows in
 * the top bar, never floating over the page; popped out, this card is the
 * window's content. Mounted once by the app layout, it also owns the pop-out's
 * lifecycle and answers the bot's call_settings requests. Prop-free: it reads the call state itself.
 */
import { useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useLiveCallBot, useShownCall, useVoiceCallControls } from "../voiceCallControls";
import { useAppStore } from "@/lib/useAppStore";
import { useBotBySlug } from "@/lib/useBots";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { CallCapsule } from "./CallCapsule";
import { CallLiveMessage } from "./CallLiveMessage";
import { CallBotColor, useCallLight, type CallLight } from "./callLight";
import { dockCall, useAutoPopOut, useCallPopout } from "./callPopout";
import { chatAuthorPresentation } from "./messageAuthor";
import { useViewerAuthor } from "./useViewerAuthor";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useCallVolumeSync } from "./callSettings";
import CallSettingRequests from "./CallSettingRequests";
import { getPalette } from "@/lib/botColorUtils";
import { DroppedUtterance } from "./CallDroppedUtterance";

/** TASK-4094: the words wait for the send keyword, however long that takes. */
export const NOT_SENT = "Not sent yet";

/** The state in one word, as the prototype's header shows it. */
export function followerStateWord(light: CallLight): string {
  switch (light) {
    case "ending": return "Ending…";
    case "ended": return "Call ended";
    case "endFailed": return "Mic off";
    case "connecting": return "Connecting…";
    case "reconnecting": return "Reconnecting…";
    case "muted": return "Muted";
    case "talking": return "Hearing you";
    case "review": return "About to send";
    case "thinking": return "Thinking";
    case "speaking": return "Talking";
    case "paused": return "Paused";
    case "stalled": return "Waiting";
    default: return "Listening";
  }
}

/** Where the card shows: "page", "window" (popped out) or nowhere. Pure, for the rule's tests. */
export function followerPlacement({ live, bot, composerVisible, popped }: { live: boolean; bot: string | null; composerVisible: boolean; popped: boolean }): "page" | "window" | null {
  if (!live || !bot) return null;
  if (popped) return "window";
  return composerVisible ? null : "page";
}

export function CallFollowerCard() {
  const controls = useShownCall();
  const live = useVoiceCallControls((s) => !!s.controls?.inCall && !s.ending);
  const bot = useLiveCallBot();
  useCallVolumeSync(controls?.callBot);
  const popWin = useCallPopout((s) => s.win);
  // The pop-out window docks once the call is over.
  useLayoutEffect(() => { if (popWin && !bot) dockCall(); }, [popWin, bot]);
  // The layout unmounts this card when the call ends, before the effect above
  // can run, so close any pop-out window on the way out too.
  useLayoutEffect(() => () => dockCall(), []);
  // TASK-3048: while the call is live, the browser may lift it into its own window when the tab is hidden.
  useAutoPopOut(live);
  return (
    <>
      <CallSettingRequests />
      {bot && controls && popWin && createPortal(<FollowerCardBody bot={bot} />, popWin.document.body)}
    </>
  );
}

/** The viewer's own author and bubble colours, so live words look as they will in the chat. */
export function useCallerBubble() {
  const colors = useBotColors();
  const viewerId = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(viewerId || null);
  return useMemo(() => chatAuthorPresentation(viewerAuthor, undefined, {
    colorMap: colors, viewerId, paletteReady: true, viewerAuthor: null, viewerPending: false, botPending: false,
  }), [viewerAuthor, colors, viewerId]);
}

function FollowerCardBody({ bot }: { bot: string }) {
  const controls = useShownCall()!;
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const call = useCallLight(bot);
  const { bot: profile } = useBotBySlug(bot);
  const botPalette = getPalette(useBotColors(), profile?.color);
  const me = useCallerBubble();
  // TASK-2863/3031: words the cleanup pass dropped, with Send anyway (not while something
  // newer is live). Replay lives on the reply in the chat, not on this card.
  const dropped = useVoiceCallControls((s) => s.droppedUtterance);
  const pending = useVoiceCallControls((s) => s.pendingSubmit);
  const liveText = useVoiceCallControls((s) => s.liveUserText);
  // The click happens in the pop-out window: route the main tab, dock the call
  // back into it and bring that tab forward. No Open chat button:
  // Chrome's own back-to-tab icon does that (TASK-3048 reopen).
  const openChat = (b: string) => {
    navigate(`/chat/${encodeURIComponent(b)}`);
    window.focus(); // while the click's activation is fresh, before the window closes
    dockCall();
  };
  const name = controls.botLabel || profile?.name || bot;
  return (
    <div
      ref={ref}
      className="call-fol"
      data-testid="call-follower"
      data-call-light={call?.light ?? "connecting"}
      data-popped=""
      role="region"
      aria-label={`Call with ${name}`}
    >
      <CallBotColor bot={bot} target={ref} />
      <div className="call-fol-head">
        <BotAvatar size="sm" className="!h-[22px] !w-[22px]" avatar={profile?.avatar} avatarRender={profile?.avatar_render} palette={botPalette} />
        <span className="name">{name}</span>
        <small aria-live="polite" data-testid="call-follower-state">{call?.light === "review" && pending?.keyword ? NOT_SENT : followerStateWord(call?.light ?? "connecting")}</small>
      </div>
      <div className="call-fol-live">
        {me && (
          <CallLiveMessage
            botId={bot}
            lastUser={null}
            author={me.author}
            palette={me.palette}
            isOutgoing
            follower={{ onEdit: openChat }}
          />
        )}
      </div>
      {dropped && !pending && !liveText && <DroppedUtterance controls={controls} text={dropped} />}
      <div className="call-fol-row">
        <CallCapsule controls={controls} />
      </div>
    </div>
  );
}
