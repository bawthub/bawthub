/**
 * TASK-3047: the call when its chat is not on screen. It never floats over the
 * page: it lives in the app's top bar, in layout.
 *
 * - variant "pill": a compact pill in the top bar's free space (wide bars).
 * - variant "row": one slim full-width row directly under the top bar, in
 *   normal flow (narrow bars). CSS container queries on the top bar choose
 *   which of the two shows; both are mounted by the nav.
 *
 * Contents: the call light running round the whole pill/row, bot avatar,
 * "Name · state" (the pill never shortens the name; the narrow row may), then
 * the call's own time / Mute / End controls (CallCapsule), labels shown. The avatar and word
 * open the call's chat. No replies, Stop or Replay here.
 *
 * TASK-3779: CallTopBarWords floats the caller's own words under either form
 * while they speak and through the review countdown, with its actions. It is
 * an overlay, mounted once by the nav, so the page never moves.
 */
import { useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useBesideBotStrip } from "@/app/(app)/botStrip";
import { useVoiceCallControls } from "../voiceCallControls";
import { useBotBySlug } from "@/lib/useBots";
import { getPalette } from "@/lib/botColorUtils";
import { BotAvatar } from "./BotAvatar";
import { CallCapsule } from "./CallCapsule";
import { CallBotColor, useCallLight } from "./callLight";
import { useCallPopout } from "./callPopout";
import { composerOnScreen, useComposerPresence } from "./callComposerPresence";
import { followerPlacement, followerStateWord, useCallerBubble } from "./CallFollowerCard";
import { CallLiveMessage, reviewCountdownStyle, useReviewCountdown } from "./CallLiveMessage";
import { useBotColors } from "./useBotColors";

/** The bot of a live call, or null when there is none. */
function useLiveCallBot(): string | null {
  const controls = useVoiceCallControls((s) => s.controls);
  const requestedBot = useVoiceCallControls((s) => (s.startRequested ? s.requestedBot : null));
  const bot = controls?.callBot ?? requestedBot ?? null;
  const live = !!controls && (controls.inCall || controls.isStarting || !!requestedBot);
  return live ? bot : null;
}

export function CallTopBarPill({ variant }: { variant: "pill" | "row" }) {
  const bot = useLiveCallBot();
  const visible = useComposerPresence((s) => s.visible);
  const covered = useComposerPresence((s) => s.covered);
  const popped = useCallPopout((s) => !!s.win);
  const placement = followerPlacement({ live: !!bot, bot, composerVisible: composerOnScreen(visible, bot, covered), popped });
  if (!bot || placement !== "page") return null;
  return <PillBody bot={bot} variant={variant} />;
}

/** The caller's words under the bar, only while the call's chat is not on the page. */
export function CallTopBarWords() {
  const bot = useLiveCallBot();
  // A dialog over the call's chat brings the bar back, but the words are still in that chat.
  const chatOnPage = useComposerPresence((s) => composerOnScreen(s.visible, bot));
  const popped = useCallPopout((s) => !!s.win);
  if (!bot || followerPlacement({ live: true, bot, composerVisible: chatOnPage, popped }) !== "page") return null;
  return <WordsBody bot={bot} />;
}

function WordsBody({ bot }: { bot: string }) {
  const navigate = useNavigate();
  const me = useCallerBubble();
  if (!me) return null;
  return (
    <CallLiveMessage
      botId={bot}
      lastUser={null}
      author={me.author}
      palette={me.palette}
      isOutgoing
      follower={{ onEdit: (b) => navigate(`/chat/${encodeURIComponent(b)}`), wordsOnly: true }}
    />
  );
}

function PillBody({ bot, variant }: { bot: string; variant: "pill" | "row" }) {
  const controls = useVoiceCallControls((s) => s.controls)!;
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const call = useCallLight(bot);
  const light = call?.light ?? "connecting";
  const { bot: profile } = useBotBySlug(bot);
  const botPalette = getPalette(useBotColors(), profile?.color);
  const name = controls.botLabel || profile?.name || bot;
  const word = followerStateWord(light);
  const pendingSubmit = useVoiceCallControls((s) => s.pendingSubmit);
  const pending = light === "review" ? pendingSubmit : null;
  const stateRef = useRef<HTMLSpanElement>(null);
  useReviewCountdown(stateRef, pending);
  useBesideBotStrip("menu", variant === "row");
  return (
    <div
      ref={ref}
      className={variant === "row" ? "call-bar call-bar-row @container/composer" : "call-bar call-bar-pill"}
      data-testid={variant === "row" ? "call-bar-row" : "call-bar-pill"}
      data-call-light={light}
      role="region"
      aria-label={`Call with ${name}`}
    >
      <CallBotColor bot={bot} target={ref} />
      {/* The call light runs round the whole pill or row, as on the call's composer. */}
      <span data-call-ring aria-hidden="true" />
      <button
        type="button"
        className="call-bar-open"
        onClick={() => navigate(`/chat/${encodeURIComponent(bot)}`)}
        title={`Open the chat with ${name}`}
        aria-label={`Open the chat with ${name}, ${word}`}
        data-testid="call-bar-open"
      >
        <span className="call-bar-avatar">
          <BotAvatar size="sm" className="!h-[26px] !w-[26px]" avatar={profile?.avatar} avatarRender={profile?.avatar_render} palette={botPalette} />
        </span>
        <span className="call-bar-label">
          <span className="call-bar-name" data-testid="call-bar-name">{name}</span>
          <span className="call-bar-sep" aria-hidden="true">·</span>
          <span
            ref={stateRef}
            className={`call-bar-state${pending ? " call-live-count" : ""}`}
            style={pending ? reviewCountdownStyle(pending) : undefined}
            aria-live="polite"
            data-testid="call-bar-state"
          >
            {pending ? <>Sending in <span data-s={Math.ceil(pending.seconds)} /></> : word}
          </span>
        </span>
      </button>
      <CallCapsule controls={controls} />
    </div>
  );
}
