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
  covered = false,
  botSlug,
  onClose,
  sheetRef,
}: {
  open: boolean;
  /** Studio is over it (TASK-3932). It stays mounted, so its call, speech and
   *  draft carry on, and it is back when Studio closes. */
  covered?: boolean;
  botSlug: string;
  onClose: () => void;
  /** The sheet while it is mounted, so the camera can keep the avatar above it (TASK-5009). */
  sheetRef?: React.Ref<HTMLDivElement>;
}): React.ReactElement | null {
  const { bot } = useBotBySlug(botSlug);
  if (!open || !botSlug) return null;

  return (
    <div
      ref={sheetRef}
      data-avatar-conversation=""
      className={`absolute left-0 right-[var(--app-bot-rail-width,0px)] bottom-0 z-30 flex h-[62dvh] flex-col overflow-hidden rounded-t-2xl border border-white/12 bg-slate-950/95 shadow-2xl shadow-black/50 backdrop-blur-xl${covered ? " invisible" : ""}`}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-2.5">
        <h3 className="text-body font-semibold text-white/85">Conversation{bot?.name ? ` with ${bot.name}` : ""}</h3>
        <button type="button" onClick={onClose} aria-label="Hide messages" title="Hide messages" className="-my-1.5 -mr-3 flex h-11 w-11 items-center justify-center rounded-full text-white/70 outline-none transition hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-200/70">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <ChatUI botId={botSlug} isPrimary={false} />
      </div>
    </div>
  );
}
