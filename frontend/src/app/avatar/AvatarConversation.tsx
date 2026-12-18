"use client";

/**
 * TASK-3135/3272: the avatar page's conversation on narrow screens, a bottom
 * sheet holding the bot's real chat (ChatUI: history, scroll-back, tool
 * calls, questions, the live call bubble and its composer). Wide screens put
 * the same ChatUI in its own pane beside the avatar (WorkspaceSplitLayout).
 */

import React from "react";
import { X } from "lucide-react";
import { useBotBySlug } from "@/lib/useBots";
import ChatUI from "../chat/ChatUI";

export default function AvatarConversation({
  open,
  botSlug,
  onClose,
}: {
  open: boolean;
  botSlug: string;
  onClose: () => void;
}): React.ReactElement | null {
  const { bot } = useBotBySlug(botSlug);
  if (!open || !botSlug) return null;

  return (
    <div
      data-avatar-conversation=""
      className="absolute inset-x-0 bottom-0 z-30 flex h-[62dvh] flex-col overflow-hidden rounded-t-2xl border border-white/12 bg-slate-950/95 shadow-2xl shadow-black/50 backdrop-blur-xl"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-2.5">
        <h3 className="text-body font-semibold text-white/85">Conversation{bot?.name ? ` with ${bot.name}` : ""}</h3>
        <button type="button" onClick={onClose} aria-label="Close conversation" className="flex h-8 w-8 items-center justify-center text-white/40 transition hover:text-white/80">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <ChatUI botId={botSlug} isPrimary={false} />
      </div>
    </div>
  );
}
