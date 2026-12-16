"use client";

/**
 * TASK-3135: the avatar page's full conversation, opened from the top row or
 * by tapping the subtitle. The shared BubbleTranscript, as a bottom sheet on
 * phones and a right-hand panel on desktop.
 */

import React, { useMemo } from "react";
import { X } from "lucide-react";
import { useBotBySlug } from "@/lib/useBots";
import { useBotColors } from "../chat/useBotColors";
import { getPalette } from "../chat/botColors";
import BubbleTranscript from "../chat/BubbleTranscript";

export default function AvatarConversation({
  open,
  botSlug,
  selectedUser,
  onClose,
  footer,
}: {
  open: boolean;
  botSlug: string;
  selectedUser: string | null;
  onClose: () => void;
  /** Shown under the transcript (TASK-3224: the call's words being heard). */
  footer?: React.ReactNode;
}): React.ReactElement | null {
  const { bot } = useBotBySlug(botSlug);
  const colorMap = useBotColors();
  const palette = useMemo(() => getPalette(colorMap, bot?.color ?? null), [colorMap, bot?.color]);
  if (!open || !botSlug) return null;

  return (
    <div
      data-avatar-conversation=""
      className="absolute inset-x-0 bottom-[var(--avatar-composer-h,0px)] z-30 flex h-[60dvh] flex-col rounded-t-2xl border border-white/12 bg-slate-950/95 shadow-2xl shadow-black/50 backdrop-blur-xl lg:inset-x-auto lg:right-3 lg:top-[calc(var(--app-nav-height,56px)+var(--event-row-offset,0px)+var(--ops-strip-offset,0px)+52px)] lg:h-auto lg:w-[24rem] lg:rounded-2xl"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-2.5">
        <h3 className="text-body font-semibold text-white/85">Conversation{bot?.name ? ` with ${bot.name}` : ""}</h3>
        <button type="button" onClick={onClose} aria-label="Close conversation" className="text-white/40 transition hover:text-white/80">
          <X className="h-4 w-4" />
        </button>
      </div>
      <BubbleTranscript
        botSlug={botSlug}
        selectedUser={selectedUser}
        palette={palette}
        className="min-h-0 flex-1 px-3 py-3"
        emptyState={
          <div className="flex h-full items-center justify-center text-center text-caption text-white/35">
            No messages yet
          </div>
        }
      />
      {footer}
    </div>
  );
}
