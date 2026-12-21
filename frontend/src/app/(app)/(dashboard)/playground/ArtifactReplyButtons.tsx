"use client";

/**
 * TASK-3493: Quick reply and Reply in chat for one Playground artifact, on
 * its inbox row and its chat card. Both put a reference to the artifact
 * (id and current version) at the top of the message, so the bot revises the
 * version the user looked at.
 *  - Quick reply opens the bot bar's quick chat beside the button, prefilled;
 *    the user types, sends and stays where he is.
 *  - Reply in chat puts the reference in that bot's chat draft and goes there.
 */
import { useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { MessageSquareShare, Reply } from "lucide-react";
import { QuickBotChat } from "@/app/(app)/FloatingBotList";
import { useAppStore } from "@/app/useAppStore";
import { useBotColors } from "@/app/chat/useBotColors";
import { useChatUiStore } from "@/app/chat/useChatUiStore";
import { getPalette } from "@/lib/botColorUtils";
import { useRouter } from "@/lib/routing";
import { useBots } from "@/lib/useBots";
import type { PlaygroundArtifact } from "./api";
import { artifactReference, draftWithReference } from "./artifactReply";

type Anchor = { left: number; top: number; width: number; height: number };
type Artifact = Pick<PlaygroundArtifact, "id" | "title" | "revision" | "sender_bot_id" | "task_id">;

export function ArtifactReplyButtons({ artifact, variant, className = "", buttonClassName, iconClassName = "h-4 w-4", labelClassName, onNavigate }: {
  artifact: Artifact;
  /** `icons`: inbox row buttons. `links`: small labelled actions under a chat card. */
  variant: "icons" | "links";
  className?: string;
  /** `icons` only: replaces the button class (the viewer header's bordered tools). */
  buttonClassName?: string;
  iconClassName?: string;
  /** `icons` only: when set, a short word label shows under each icon (the viewer header). */
  labelClassName?: string;
  /** Called before Reply in chat or open-full-chat navigates away (the viewer closes itself). */
  onNavigate?: () => void;
}) {
  const { bots } = useBots();
  const colors = useBotColors();
  const router = useRouter();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const bot = bots.find((b) => b.slug === artifact.sender_bot_id);
  if (!bot) return null;
  const name = bot.name || bot.slug;

  const quickReply = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (anchor) { setAnchor(null); return; }
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    setAnchor({ left, top, width, height });
  };
  const replyInChat = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const store = useChatUiStore.getState();
    store.setDraft(bot.slug, draftWithReference(store.byBot[bot.slug]?.draft ?? "", artifact));
    onNavigate?.();
    router.push(`/chat/${encodeURIComponent(bot.slug)}`);
  };
  const iconButton = buttonClassName
    ?? "touch-hit flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white";

  const buttons = variant === "icons" ? (
    <>
      <button type="button" onClick={quickReply} aria-expanded={!!anchor} data-bot-slug={bot.slug}
        className={iconButton}
        aria-label={`Quick reply to ${name} about ${artifact.title}`} title="Quick reply">
        <Reply className={iconClassName} aria-hidden />
        {labelClassName && <span className={labelClassName} aria-hidden>Reply</span>}
      </button>
      <button type="button" onClick={replyInChat}
        className={iconButton}
        aria-label={`Reply in ${name}'s chat about ${artifact.title}`} title="Reply in chat">
        <MessageSquareShare className={iconClassName} aria-hidden />
        {labelClassName && <span className={labelClassName} aria-hidden>In chat</span>}
      </button>
    </>
  ) : (
    <span className={`flex items-center gap-3 ${className}`}>
      <button type="button" onClick={quickReply} aria-expanded={!!anchor} data-bot-slug={bot.slug}
        className="inline-flex min-h-8 items-center gap-1 text-caption text-pink-200/85 underline-offset-2 hover:underline">
        <Reply className="h-3.5 w-3.5" aria-hidden />Quick reply
      </button>
      <button type="button" onClick={replyInChat}
        className="inline-flex min-h-8 items-center gap-1 text-caption text-pink-200/85 underline-offset-2 hover:underline">
        <MessageSquareShare className="h-3.5 w-3.5" aria-hidden />Reply in chat
      </button>
    </span>
  );

  return (
    <>
      {buttons}
      {anchor && typeof document !== "undefined" && createPortal(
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
      )}
    </>
  );
}
