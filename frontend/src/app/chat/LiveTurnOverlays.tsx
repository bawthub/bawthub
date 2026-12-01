"use client";

import type { BotColorPalette } from "@/lib/botColorUtils";
import type { Message } from "./messageTypes";
import FloatingReasoningOverlay from "./FloatingReasoningOverlay";
import ChangedFilesDock from "./changedFiles/ChangedFilesDock";

interface LiveTurnOverlaysProps {
  botId: string;
  botName: string;
  botAvatar?: string | null;
  botAvatarRender?: string | null;
  botPalette: BotColorPalette;
  sessionId: string | null;
  messages: Message[];
  onStopTurn?: (turnId: string) => void | Promise<void>;
  onResumeTurn?: (turnId: string, userMessageId: string, instruction?: string) => void | Promise<void>;
  bottomOffset: number;
}

/** Pane-scoped live turn chrome that never participates in transcript layout. */
export default function LiveTurnOverlays({
  botId,
  botName,
  botAvatar,
  botAvatarRender,
  botPalette,
  sessionId,
  messages,
  onStopTurn,
  onResumeTurn,
  bottomOffset,
}: LiveTurnOverlaysProps) {
  return (
    <>
      <FloatingReasoningOverlay
        key={`${botId}:${sessionId ?? "continuous"}`}
        botId={botId}
        botName={botName}
        botAvatar={botAvatar}
        botAvatarRender={botAvatarRender}
        botPalette={botPalette}
        sessionId={sessionId}
        messages={messages}
        onStopTurn={onStopTurn}
        onResumeTurn={onResumeTurn}
      />
      <ChangedFilesDock botId={botId} bottomOffset={bottomOffset} />
    </>
  );
}
