"use client";

import { useEffect } from "react";
import { notifyBotRailBounds } from "../(app)/botRailFill";
import type { BotColorPalette } from "@/lib/botColorUtils";
import type { Message } from "./messageTypes";
import FloatingReasoningOverlay from "./FloatingReasoningOverlay";
import ChangedFilesDock from "./changedFiles/ChangedFilesDock";
import type { CommitChangedFiles } from "./changedFiles/types";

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
  userId: string;
  onCommitChangedFiles?: CommitChangedFiles;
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
  userId,
  onCommitChangedFiles,
}: LiveTurnOverlaysProps) {
  // TASK-2889: the bot rail stops above the composer stack, so tell it whenever
  // the stack's height changes or the chat unmounts. In device full screen no
  // viewport resize would re-measure it, and a stale tall stack cut the rail off.
  useEffect(() => {
    notifyBotRailBounds();
    return notifyBotRailBounds;
  }, [bottomOffset]);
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
      <ChangedFilesDock botId={botId} userId={userId} sessionId={sessionId} messages={messages} onCommit={onCommitChangedFiles} bottomOffset={bottomOffset} />
    </>
  );
}
