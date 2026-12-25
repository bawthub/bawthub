"use client";

/**
 * TASK-3493: Quick reply and Reply in chat for one Playground artifact, on
 * its inbox row and its chat card. Both put a reference to the artifact
 * (id and current version) at the top of the message, so the bot revises the
 * version the user looked at.
 *  - Quick reply opens the bot bar's quick chat beside the button, prefilled;
 *    the user types, sends and stays where he is.
 *  - Reply in chat puts the reference in that bot's chat draft and goes there.
 *  - Approve (TASK-3801) opens a small popup for an optional comment
 *    (TASK-4112) and sends "Approved: …" with it.
 */
import { useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Check, MessageSquareShare, Reply, ThumbsUp } from "lucide-react";
import { QuickBotChat } from "@/app/(app)/FloatingBotList";
import { useAppStore } from "@/app/useAppStore";
import { useBotColors } from "@/app/chat/useBotColors";
import { useChatUiStore } from "@/app/chat/useChatUiStore";
import { getPalette } from "@/lib/botColorUtils";
import { useRouter } from "@/lib/routing";
import { isAgentBot, useBots, type BotRecord } from "@/lib/useBots";
import { usePreference } from "@/lib/preferences";
import { notify } from "@/app/notifications";
import { useInjectUserPrefix } from "@/app/chat/chatPreferences";
import { sendDirectMessage } from "@/app/chat/directMessage/sendDirectMessage";
import { useChatStreamActions } from "@/app/chat/stream/chatStreamActions";
import { sendsInlineAttachments } from "@/app/chat/stream/privateAttachments";
import { useViewerAuthor } from "@/app/chat/useViewerAuthor";
import { STREAMING_VOICE_PREF_KEY } from "@/app/chat/voice/voicePrefs";
import { recordApproval, revisionOf, type PlaygroundArtifact } from "./api";
import { ApprovePopup } from "./ApprovePopup";
import { approvalOf, approveArtifact, keyOf, setComment, useApprovals } from "./approveArtifact";
import { artifactReference, draftWithReference } from "./artifactReply";
import { useMailbox } from "./mailbox";

type Anchor = { left: number; top: number; width: number; height: number };
type Artifact = Pick<PlaygroundArtifact, "id" | "title" | "revision" | "sender_bot_id" | "task_id" | "approved_revisions">;

/** Thumbs up: tells the bot this revision is approved, with an optional comment, then stays "Approved". */
export function ApproveButton({ artifact, bot, variant, className, style }: {
  artifact: Artifact;
  bot: BotRecord;
  /** `icons`: list row. `links`: under a chat card. `tool`: the viewer's toolbar, word under the icon. */
  variant: "icons" | "links" | "tool";
  className: string;
  style?: CSSProperties;
}) {
  const userId = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(userId);
  const [injectUserPrefix] = useInjectUserPrefix();
  const [ttsByBot] = usePreference<Record<string, boolean>>(STREAMING_VOICE_PREF_KEY, {});
  const chatStream = useChatStreamActions();
  const { refresh } = useMailbox();
  const step = useApprovals((s) => approvalOf(artifact, s.steps));
  const approved = step === "approved";
  const inert = approved || step === "busy";
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const key = keyOf(artifact);
  // The revision being commented on, so another version never inherits an open popup.
  const [commenting, setCommenting] = useState<string | null>(null);
  const comment = useApprovals((s) => s.comments[key] ?? "");
  const open = commenting === key && !approved;

  const close = () => {
    setCommenting(null);
    button.current?.focus({ preventScroll: true });
  };
  const press = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (inert) return;
    // Already delivered: only saving it is left, so there is nothing to add.
    if (step === "sent") { void approve(); return; }
    setCommenting(key);
  };
  const approve = async () => {
    if (inert) return;
    const error = await approveArtifact(artifact, {
      send: (body) => sendDirectMessage({
        recipient: { ...bot, isAgent: isAgentBot(bot), isPrivate: sendsInlineAttachments(bot) },
        body, userId, viewerAuthor, injectUserPrefix, ttsMode: ttsByBot[bot.slug] ?? false, chatStream,
      }),
      record: recordApproval,
    });
    // Not sent: the popup keeps the comment (and comes back if it was closed meanwhile).
    if (!approvalOf(artifact, useApprovals.getState().steps)) setCommenting(key);
    else if (popup.current?.contains(document.activeElement)) close();
    else setCommenting(null); // focus has moved on; leave it there
    if (error) notify.error(error, { source: "Playground", dedupeKey: `playground-approve-${artifact.id}` });
    refresh();
  };

  const version = `version ${revisionOf(artifact)} of ${artifact.title}`;
  const word = approved ? "Approved" : step === "busy" ? "Sending…" : "Approve";
  // Green means approved, never "press me" (TASK-3916).
  const approvedLook = `!text-emerald-300 cursor-default ${variant === "tool" ? "!border-emerald-400/40 !bg-emerald-800/40" : ""}`;
  const iconSize = variant === "tool" ? "h-5 w-5" : variant === "icons" ? "h-4 w-4" : "h-3.5 w-3.5";
  return (
    <>
    {/* aria-disabled, not disabled: focus stays put and the tap never falls through to the row. */}
    <button ref={button} type="button" onClick={press} aria-disabled={inert} aria-haspopup={approved ? undefined : "dialog"} aria-expanded={approved ? undefined : open} style={style}
      className={`${className} ${approved ? approvedLook : step === "busy" ? "opacity-60" : ""}`}
      aria-label={approved ? `Approved ${version}` : `Approve ${version} and tell ${bot.name || bot.slug}`}
      title={word} data-testid="playground-approve" data-approval={step}>
      {/* The icon changes once approved, so the state never rests on color alone. */}
      {approved && variant === "tool"
        ? <Check className={iconSize} aria-hidden />
        : <ThumbsUp className={`${iconSize} ${approved ? "fill-current" : ""}`} aria-hidden />}
      {variant === "links" ? word
        : variant === "tool" && <span className="text-caption leading-none whitespace-nowrap" aria-hidden>{word}</span>}
    </button>
    <ApprovePopup open={open} anchorRef={button} popupRef={popup} label={`Approve ${version}`} comment={comment} sending={step === "busy"}
      onComment={(text) => setComment(key, text)} onApprove={() => void approve()} onClose={close} />
    </>
  );
}

/**
 * Both reply actions for one artifact, for any control that offers them.
 * Null when its bot no longer exists. Render `popover` beside the controls.
 */
export function useArtifactReply(artifact: Artifact, onNavigate?: () => void) {
  const { bots } = useBots();
  const colors = useBotColors();
  const router = useRouter();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const bot = bots.find((b) => b.slug === artifact.sender_bot_id);
  if (!bot) return null;
  const name = bot.name || bot.slug;
  return {
    bot,
    /** The quick chat is open. */
    replying: !!anchor,
    quickReplyLabel: `Quick reply to ${name} about ${artifact.title}`,
    inChatLabel: `Reply in ${name}'s chat about ${artifact.title}`,
    /** Open (or close) the quick chat beside `beside`. */
    quickReply: (beside: HTMLElement) => {
      if (anchor) { setAnchor(null); return; }
      const { left, top, width, height } = beside.getBoundingClientRect();
      setAnchor({ left, top, width, height });
    },
    replyInChat: () => {
      const store = useChatUiStore.getState();
      store.setDraft(bot.slug, draftWithReference(store.byBot[bot.slug]?.draft ?? "", artifact));
      onNavigate?.();
      router.push(`/chat/${encodeURIComponent(bot.slug)}`);
    },
    popover: anchor && typeof document !== "undefined" ? createPortal(
      <QuickBotChat
        bot={bot}
        palette={getPalette(colors, bot.color)}
        anchor={anchor}
        selectedUser={selectedUser}
        initialDraft={artifactReference(artifact)}
        onClose={() => setAnchor(null)}
        onOpenFullChat={() => { setAnchor(null); onNavigate?.(); router.push(`/chat/${encodeURIComponent(bot.slug)}`); }}
        onOpenBotEditor={() => { setAnchor(null); router.push(`/bots?bot=${encodeURIComponent(bot.slug)}`); }}
      />,
      document.body,
    ) : null,
  };
}

export function ArtifactReplyButtons({ artifact, variant, className = "" }: {
  artifact: Artifact;
  /** `icons`: inbox row buttons. `links`: small labelled actions under a chat card. */
  variant: "icons" | "links";
  className?: string;
}) {
  const reply = useArtifactReply(artifact);
  if (!reply) return null;
  const { bot, replying } = reply;
  const quickReply = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    reply.quickReply(event.currentTarget);
  };
  const replyInChat = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    reply.replyInChat();
  };
  const iconButton = "touch-hit flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white";

  const buttons = variant === "icons" ? (
    <>
      <button type="button" onClick={quickReply} aria-expanded={replying} data-bot-slug={bot.slug}
        className={iconButton} aria-label={reply.quickReplyLabel} title="Quick reply">
        <Reply className="h-4 w-4" aria-hidden />
      </button>
      <button type="button" onClick={replyInChat}
        className={iconButton} aria-label={reply.inChatLabel} title="Reply in chat">
        <MessageSquareShare className="h-4 w-4" aria-hidden />
      </button>
      <ApproveButton artifact={artifact} bot={bot} variant="icons" className={iconButton} />
    </>
  ) : (
    <span className={`flex items-center gap-3 ${className}`}>
      <button type="button" onClick={quickReply} aria-expanded={replying} data-bot-slug={bot.slug}
        className="inline-flex min-h-8 items-center gap-1 text-caption text-pink-200/85 underline-offset-2 hover:underline">
        <Reply className="h-3.5 w-3.5" aria-hidden />Quick reply
      </button>
      <button type="button" onClick={replyInChat}
        className="inline-flex min-h-8 items-center gap-1 text-caption text-pink-200/85 underline-offset-2 hover:underline">
        <MessageSquareShare className="h-3.5 w-3.5" aria-hidden />Reply in chat
      </button>
      <ApproveButton artifact={artifact} bot={bot} variant="links"
        className="inline-flex min-h-8 items-center gap-1 text-caption text-pink-200/85 underline-offset-2 hover:underline" />
    </span>
  );

  return (
    <>
      {buttons}
      {reply.popover}
    </>
  );
}
