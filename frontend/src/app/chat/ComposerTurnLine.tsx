"use client";

import React, { useEffect, useState } from "react";
import { isFailedTurnStatus } from "./turns/failedTurnBots";

export type ComposerTurnLineTone = "busy" | "attention" | "error";

/** The bot bar's streaming "spine" colours: a gradient that fades at both ends
 * plus a soft glow. Brighter, with a wider bright centre, than the bot bar's
 * vertical spine: lying along the composer's own border it otherwise reads as
 * the old plain border. */
const LINE: Record<ComposerTurnLineTone, { color: string; glow: string }> = {
  busy: { color: "rgba(103, 232, 249, 0.9)", glow: "rgba(103, 232, 249, 0.55)" },
  attention: { color: "rgba(251, 191, 36, 0.9)", glow: "rgba(251, 191, 36, 0.5)" },
  error: { color: "rgba(248, 113, 113, 0.9)", glow: "rgba(248, 113, 113, 0.55)" },
};

/** TASK-3237: the composer's lit top edge. Cyan while the bot works, amber when
 * the turn is stalled or waiting on the user, red after a turn failed. It sweeps
 * in once when its tone changes and then holds still: no looping animation
 * (TASK-2982). Positioned against the composer panel. */
export default function ComposerTurnLine({ tone }: { tone: ComposerTurnLineTone }): React.ReactElement {
  const line = LINE[tone];
  return (
    <span
      key={tone}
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
