/**
 * TASK-3047: the call when its chat is not on screen (design: TASK-3029
 * prototype, .fol). One rule: while the composer of the call's chat is visible,
 * the call lives there (TASK-3046 capsule, TASK-3044 live message) and this
 * renders nothing. Anywhere else (Tasks, Home, another chat, a split pane
 * without it) the same two pieces show as one small card, bottom right, above
 * whatever composer is under it. In the pop-out window (TASK-2871/3048) the
 * card is the window's content. Prop-free: it reads the call state itself.
 */
import { useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useVoiceCallControls } from "../voiceCallControls";
import { useAppStore } from "../useAppStore";
import { useBotBySlug } from "@/lib/useBots";
import { BotAvatar } from "./BotAvatar";
import { CallCapsule } from "./CallCapsule";
import { CallLiveMessage } from "./CallLiveMessage";
import { CallBotColor, useCallLight, type CallLight } from "./callLight";
import { dockCall, useAutoPopOut, useCallPopout } from "./callPopout";
import { composerOnScreen, useComposerPresence } from "./callComposerPresence";
import { chatAuthorPresentation } from "./messageAuthor";
import { useViewerAuthor } from "./useViewerAuthor";
import { useBotColors } from "./useBotColors";
import { useCallVolumeSync } from "./callSettings";
import { getPalette } from "@/lib/botColorUtils";
import { DroppedUtterance } from "./CallDroppedUtterance";
import { CallReplayButton, CallReplayRow } from "./CallReplayRow";
import { useCallReplay } from "./callReplay";

/** The state in one word, as the prototype's header shows it. */
export function followerStateWord(light: CallLight): string {
  switch (light) {
    case "connecting": return "Connecting…";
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

/** px the card lifts to clear composers under its corner (measured on resize events only). */
function useComposerLift(cardRef: React.RefObject<HTMLElement | null>, visible: HTMLElement[], on: boolean): void {
  useLayoutEffect(() => {
    const card = cardRef.current;
    const stage = card?.parentElement;
    if (!on || !card || !stage) return;
    const measure = () => {
      const c = card.getBoundingClientRect();
      const h = window.innerHeight;
      let lift = 0;
      for (const el of visible) {
        const r = el.getBoundingClientRect();
        if (r.right > c.left && r.left < c.right) lift = Math.max(lift, Math.ceil(h - r.top));
      }
      stage.style.setProperty("--call-fol-lift", `${lift}px`);
    };
    measure();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    for (const el of visible) ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [cardRef, visible, on]);
}

export function CallFollowerCard() {
  const controls = useVoiceCallControls((s) => s.controls);
  const requestedBot = useVoiceCallControls((s) => (s.startRequested ? s.requestedBot : null));
  const bot = controls?.callBot ?? requestedBot ?? null;
  const live = !!controls && (controls.inCall || controls.isStarting || !!requestedBot);
  useCallVolumeSync(controls?.callBot);
  const visible = useComposerPresence((s) => s.visible);
  const covered = useComposerPresence((s) => s.covered);
  const popWin = useCallPopout((s) => s.win);
  const placement = followerPlacement({ live, bot, composerVisible: composerOnScreen(visible, bot, covered), popped: !!popWin });
  // The pop-out window docks once the call is over.
  useLayoutEffect(() => { if (popWin && !live) dockCall(); }, [popWin, live]);
  // TASK-3048: while the call is live, the browser may lift it into its own window when the tab is hidden.
  useAutoPopOut(!!controls?.inCall);
  if (!live || !bot || !controls) return null;
  if (placement === "window" && popWin) return createPortal(<FollowerCardBody bot={bot} popped visible={[]} />, popWin.document.body);
  // Portaled to <body>: the app container is position:fixed, i.e. its own
  // stacking context, so an in-tree z-index can never beat portaled dialogs.
  // The stage's layer (10250) sits above dialogs (z-[1000]..z-[2000]), lightbox
  // and full-screen cards, just under the call layer (CALL_LAYER_Z).
  return createPortal(
    <div className="call-fol-stage" data-testid="call-follower-stage">
      <FollowerCardBody bot={bot} hidden={placement !== "page"} visible={visible} />
    </div>,
    document.body,
  );
}

function FollowerCardBody({ bot, hidden = false, popped = false, visible }: { bot: string; hidden?: boolean; popped?: boolean; visible: HTMLElement[] }) {
  const controls = useVoiceCallControls((s) => s.controls)!;
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const call = useCallLight(bot);
  const { bot: profile } = useBotBySlug(bot);
  const colors = useBotColors();
  const botPalette = getPalette(colors, profile?.color);
  // The live message renders with the viewer's own bubble, as in the chat.
  const viewerId = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(viewerId || null);
  const me = useMemo(() => chatAuthorPresentation(viewerAuthor, undefined, {
    colorMap: colors, viewerId, paletteReady: true, viewerAuthor: null, viewerPending: false, botPending: false,
  }), [viewerAuthor, colors, viewerId]);
  useComposerLift(ref, visible, !hidden && !popped);
  // TASK-2863/3031, as the call bar had them: Replay of the last reply, and
  // words the cleanup pass dropped with Send anyway (not while something newer is live).
  const replayOpen = useCallReplay((s) => s.open);
  const dropped = useVoiceCallControls((s) => s.droppedUtterance);
  const pending = useVoiceCallControls((s) => s.pendingSubmit);
  const liveText = useVoiceCallControls((s) => s.liveUserText);
  const botTalking = controls.conversationPhase === "speaking_tts" || controls.conversationPhase === "streaming_text";
  const open = () => navigate(`/chat/${encodeURIComponent(bot)}`);
  const name = controls.botLabel || profile?.name || bot;
  return (
    <div
      ref={ref}
      className="call-fol"
      data-testid="call-follower"
      data-call-light={call?.light ?? "connecting"}
      data-popped={popped ? "" : undefined}
      hidden={hidden}
      role="region"
      aria-label={`Call with ${name}`}
    >
      <CallBotColor bot={bot} target={ref} />
      <div className="call-fol-head">
        <BotAvatar size="sm" className="!h-[22px] !w-[22px]" avatar={profile?.avatar} avatarRender={profile?.avatar_render} palette={botPalette} />
        <span className="name">{name}</span>
        <small aria-live="polite" data-testid="call-follower-state">{followerStateWord(call?.light ?? "connecting")}</small>
        <CallReplayButton inCall={controls.inCall} botTalking={botTalking} />
        <button type="button" onClick={open} data-testid="call-follower-open">Open chat</button>
      </div>
      {replayOpen && <CallReplayRow />}
      <div className="call-fol-live">
        {me && (
          <CallLiveMessage
            botId={bot}
            lastUser={null}
            author={me.author}
            palette={me.palette}
            isOutgoing
            follower={{ onEdit: (b) => navigate(`/chat/${encodeURIComponent(b)}`) }}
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
