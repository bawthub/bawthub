"use client";

/**
 * ChatTab — the avatar control panel's "Chat" tab (TASK-426).
 *
 * Extracted from the monolithic AvatarControlPanel and rebuilt on shared
 * chat components: it shows the lightweight <BubbleTranscript> (same bubble
 * view as the quick-reply popup — no tools, no virtualizer) instead of the
 * old bespoke prompt/response deck. Input now lives in the shared
 * <StandaloneComposer> at the bottom of the avatar page, so this tab is
 * read-only transcript + a small identity header.
 *
 * Self-sourcing: reads the selected bot/user from the app store and derives
 * the palette, so the panel only passes display labels.
 */

import React, { useMemo } from "react";
import { useBotBySlug } from "@/lib/useBots";
import { useAppStore } from "../../useAppStore";
import { useBotColors } from "../../chat/useBotColors";
import { getPalette } from "../../chat/botColors";
import BubbleTranscript from "../../chat/BubbleTranscript";

export interface ChatTabProps {
  selectedBotLabel: string;
  selectedVoiceLabel: string;
}

export default function ChatTab({
  selectedBotLabel,
  selectedVoiceLabel,
}: ChatTabProps): React.ReactElement {
  const selectedBot = useAppStore((s) => s.selectedBot);
  const selectedUser = useAppStore((s) => s.selectedUser);
  const { bot } = useBotBySlug(selectedBot);
  const colorMap = useBotColors();
  const palette = useMemo(
    () => getPalette(colorMap, bot?.color ?? null),
    [colorMap, bot?.color],
  );

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap gap-2 text-caption text-white/55">
        <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1">
          Bot: {selectedBotLabel}
        </span>
        <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1">
          Voice: {selectedVoiceLabel}
        </span>
      </div>

      {selectedBot ? (
        <BubbleTranscript
          botSlug={selectedBot}
          selectedUser={selectedUser || null}
          palette={palette}
          className="min-h-0 flex-1 rounded-xl border border-white/8 bg-black/20 px-3 py-3"
          emptyState={
            <div className="flex h-full items-center justify-center text-center text-caption text-white/35">
              Say something below to start the conversation.
            </div>
          }
        />
      ) : (
        <div className="flex flex-1 items-center justify-center text-center text-caption text-white/35">
          Pick a bot to start chatting.
        </div>
      )}
    </div>
  );
}
