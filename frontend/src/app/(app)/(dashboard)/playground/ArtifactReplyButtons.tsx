"use client";

/**
 * TASK-3493: Quick reply and Reply in chat for one Playground artifact, on
 * its inbox row (RowActions), its chat card and its viewer. Both put a reference to the artifact
 * (id and current version) at the top of the message, so the bot revises the
 * version the user looked at.
 *  - Quick reply opens the bot bar's quick chat beside the button, prefilled;
 *    the user types, sends and stays where he is.
 *  - Reply in chat puts the reference in that bot's chat draft and goes there.
 *  - Approve (TASK-3801) opens a small popup for an optional comment
 *    (TASK-4112) and sends "Approved: …" with it.
 */
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Check, MessageSquareShare, Reply, ThumbsUp } from "lucide-react";
import { QuickBotChat } from "@/app/chat/quickReply/QuickBotChat";
import { useAppStore } from "@/lib/useAppStore";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useRouter } from "@/lib/routing";
import { isAgentBot, useBots, type BotRecord } from "@/lib/useBots";
import { usePreference } from "@/lib/preferences";
import { notify } from "@/lib/notifications/notify";
import { useInjectUserPrefix } from "@/app/chat/chatPreferences";
import { sendDirectMessage } from "@/app/chat/directMessage/sendDirectMessage";
import { useChatStreamActions } from "@/app/chat/stream/chatStreamActions";
import { sendsInlineAttachments } from "@/app/chat/stream/privateAttachments";
import { useViewerAuthor } from "@/app/chat/useViewerAuthor";
import { STREAMING_VOICE_PREF_KEY } from "@/app/chat/voice/voicePrefs";
import { getArtifact, recordApproval, revisionOf, type PlaygroundArtifact } from "./api";
import { ApprovePopup } from "./ApprovePopup";
import { approvalOf, approveArtifact, keyOf, setComment, useApprovals } from "./approveArtifact";
import { artifactReference } from "./artifactReply";
import { replyInChat } from "./replyInChat";
import { useMailbox } from "./mailbox";

type Anchor = { left: number; top: number; width: number; height: number };
type Artifact = Pick<PlaygroundArtifact, "id" | "title" | "revision" | "sender_bot_id" | "task_id" | "approved_revisions">;

/**
 * Approving this revision, for any control that offers it. `press(button)`
 * opens the comment popup beside `button`; render `popup` next to it.
 */
export function useApproval(artifact: Artifact, bot: BotRecord, onSent?: () => void) {
  const userId = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(userId);
  const [injectUserPrefix] = useInjectUserPrefix();
  const [ttsByBot] = usePreference<Record<string, boolean>>(STREAMING_VOICE_PREF_KEY, {});
  const chatStream = useChatStreamActions();
  const { refresh } = useMailbox();
  const step = useApprovals((s) => approvalOf(artifact, s.steps));
  const approved = step === "approved";
  const inert = approved || step === "busy";
  const anchor = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const key = keyOf(artifact);
  // The revision being commented on, so another version never inherits an open popup.
  const [commenting, setCommenting] = useState<string | null>(null);
  const comment = useApprovals((s) => s.comments[key] ?? "");
  const open = commenting === key && !approved;
  // As it is once the send ends, not as it was when pressed; null once this is gone.
  const onScreen = useRef<{ key: string; onSent?: () => void } | null>(null);
  useLayoutEffect(() => {
    onScreen.current = { key, onSent };
    return () => { onScreen.current = null; };
  }, [key, onSent]);

  const close = () => {
    setCommenting(null);
    anchor.current?.focus({ preventScroll: true });
  };
  const approve = async () => {
    if (inert) return;
    const error = await approveArtifact(artifact, {
      look: getArtifact,
      send: (body) => sendDirectMessage({
        recipient: { ...bot, isAgent: isAgentBot(bot), isPrivate: sendsInlineAttachments(bot) },
        body, userId, viewerAuthor, injectUserPrefix, ttsMode: ttsByBot[bot.slug] ?? false, chatStream,
      }),
      record: recordApproval,
    });
    // Not sent: the popup keeps the comment (and comes back if it was closed meanwhile).
    if (!approvalOf(artifact, useApprovals.getState().steps)) setCommenting(key);
    else {
      if (popup.current?.contains(document.activeElement)) close();
      else setCommenting(null); // focus has moved on; leave it there
      if (onScreen.current?.key === key) onScreen.current.onSent?.();
    }
    if (error) notify.error(error, { source: "Playground", dedupeKey: `playground-approve-${artifact.id}` });
    refresh();
  };
  const press = (button: HTMLButtonElement) => {
    if (inert) return;
    anchor.current = button;
    // Already delivered: only saving it is left, so there is nothing to add.
    if (step === "sent") { void approve(); return; }
    setCommenting(key);
  };

  const version = `version ${revisionOf(artifact)} of ${artifact.title}`;
  return {
    step, approved, inert, open, press,
    label: approved ? `Approved ${version}` : `Approve ${version} and tell ${bot.name || bot.slug}`,
    word: approved ? "Approved" : step === "busy" ? "Sending…" : "Approve",
    popup: (
      <ApprovePopup open={open} anchorRef={anchor} popupRef={popup} label={`Approve ${version}`} comment={comment} sending={step === "busy"}
        onComment={(text) => setComment(key, text)} onApprove={() => void approve()} onClose={close} />
    ),
  };
}

/** Thumbs up: tells the bot this revision is approved, with an optional comment, then stays "Approved". */
export function ApproveButton({ artifact, bot, variant, className, style, onSent }: {
  artifact: Artifact;
  bot: BotRecord;
  /** The approval was sent and its version is still the one on screen here (TASK-4294). */
  onSent?: () => void;
  /** `links`: under a chat card. `tool`: the viewer's toolbar, word under the icon. */
  variant: "links" | "tool";
  className: string;
  style?: CSSProperties;
}) {
  const { step, approved, inert, open, press, label, word, popup } = useApproval(artifact, bot, onSent);
  // Green means approved, never "press me" (TASK-3916).
  const approvedLook = `!text-emerald-300 cursor-default ${variant === "tool" ? "!border-emerald-400/40 !bg-emerald-800/40" : ""}`;
  const iconSize = variant === "tool" ? "h-5 w-5" : "h-3.5 w-3.5";
  return (
    <>
    {/* aria-disabled, not disabled: focus stays put and the tap never falls through to the row. */}
    <button type="button" onClick={(event) => { event.stopPropagation(); press(event.currentTarget); }}
      aria-disabled={inert} aria-haspopup={approved ? undefined : "dialog"} aria-expanded={approved ? undefined : open} style={style}
      className={`${className} ${approved ? approvedLook : step === "busy" ? "opacity-60" : ""}`}
      aria-label={label} title={word} data-testid="playground-approve" data-approval={step}>
      {/* The icon changes once approved, so the state never rests on color alone. */}
      {approved && variant === "tool"
        ? <Check className={iconSize} aria-hidden />
        : <ThumbsUp className={`${iconSize} ${approved ? "fill-current" : ""}`} aria-hidden />}
      {variant === "links" ? word
        : <span className="text-caption leading-none whitespace-nowrap" aria-hidden>{word}</span>}
    </button>
    {popup}
    </>
  );
}

/**
 * Both reply actions for one artifact, for any control that offers them.
 * Null when its bot no longer exists. Render `popover` beside the controls.
 */
export function useArtifactReply(artifact: Artifact) {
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
    replyInChat: () => replyInChat(bot.slug, artifactReference(artifact), router.push),
    popover: anchor && typeof document !== "undefined" ? createPortal(
      <QuickBotChat
        bot={bot}
        palette={getPalette(colors, bot.color)}
        anchor={anchor}
        selectedUser={selectedUser}
        initialDraft={artifactReference(artifact)}
        onClose={() => setAnchor(null)}
        onOpenFullChat={() => { setAnchor(null); router.push(`/chat/${encodeURIComponent(bot.slug)}`); }}
        onOpenBotEditor={() => { setAnchor(null); router.push(`/bots?bot=${encodeURIComponent(bot.slug)}`); }}
      />,
      document.body,
    ) : null,
  };
}

/** Small labelled actions under a chat card. */
export function ArtifactReplyButtons({ artifact, className = "" }: { artifact: Artifact; className?: string }) {
  const reply = useArtifactReply(artifact);
  if (!reply) return null;
  const { bot, replying } = reply;
  const link = "inline-flex min-h-8 items-center gap-1 text-caption text-pink-200/85 underline-offset-2 hover:underline";
  return (
    <>
      <span className={`flex items-center gap-3 ${className}`}>
        <button type="button" aria-expanded={replying} data-bot-slug={bot.slug} className={link}
          onClick={(event) => { event.stopPropagation(); reply.quickReply(event.currentTarget); }}>
          <Reply className="h-3.5 w-3.5" aria-hidden />Quick reply
        </button>
        <button type="button" className={link} onClick={(event) => { event.stopPropagation(); reply.replyInChat(); }}>
          <MessageSquareShare className="h-3.5 w-3.5" aria-hidden />Reply in chat
        </button>
        <ApproveButton artifact={artifact} bot={bot} variant="links" className={link} />
      </span>
      {reply.popover}
    </>
  );
}
