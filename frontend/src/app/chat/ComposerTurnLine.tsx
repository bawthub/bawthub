"use client";

import React, { useEffect, useState } from "react";
import { isFailedTurnStatus } from "./turns/failedTurnBots";

export type ComposerTurnLineTone = "busy" | "attention" | "error";

/** Line and glow colours from a bot's "#rrggbb" colour. */
export function composerLineColors(hex: string): { color: string; glow: string } {
  return { color: `${hex}e6`, glow: `${hex}8c` };
}

/** TASK-3237: the composer's lit top edge. It is the bot's own colour in every
 * state (TASK-3489: no status colours; the status chip and messages carry
 * stalled/failed, not the line). It sweeps
 * in once and then holds still: no looping animation (TASK-2982). Positioned
 * against the composer panel. `color` is the bot's "#rrggbb". */
export default function ComposerTurnLine({ tone, color }: { tone: ComposerTurnLineTone; color: string }): React.ReactElement {
  const line = composerLineColors(color);
  return (
    <span
      key={tone === "error" ? "error" : "working"}
      aria-hidden="true"
      data-composer-turn-line={tone}
      className="animate-composer-line-in pointer-events-none absolute -top-px left-3 right-3 h-[2px] rounded-full"
      style={{
        background: `linear-gradient(to right, transparent, ${line.color} 30%, ${line.color} 70%, transparent)`,
        boxShadow: `0 0 10px ${line.glow}`,
      }}
    />
  );
}

/** True after this bot's latest turn ended in an error or timeout, until its
 * next turn starts or the composer switches bots. Set from the app stream's
 * turn_complete event. Unlike the bot rail's failed dot, looking at the chat
 * does not clear it: this is the chat being looked at. */
export function useComposerTurnFailed(botId: string, turnActive: boolean): boolean {
  const [failedBot, setFailedBot] = useState<string | null>(null);
  useEffect(() => {
    const onTurnComplete = (e: Event) => {
      const detail = (e as CustomEvent<{ bot_id?: string; status?: string }>).detail;
      if (detail?.bot_id === botId && isFailedTurnStatus(detail.status)) setFailedBot(botId);
    };
    window.addEventListener("app:turn-complete", onTurnComplete);
    return () => window.removeEventListener("app:turn-complete", onTurnComplete);
  }, [botId]);
  // A new turn starting clears the failure (state adjusted during render).
  const [wasActive, setWasActive] = useState(turnActive);
  if (turnActive !== wasActive) {
    setWasActive(turnActive);
    if (turnActive) setFailedBot(null);
  }
  return failedBot === botId && !turnActive;
}
