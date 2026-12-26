"use client";

import { useCallback, type ReactNode } from "react";
import { useBots } from "@/lib/useBots";
import { useBotIcon } from "@/lib/bots/useBotIcon";

/** Who asked for a job, as the strip shows it: a bot's icon and name, or the
 * plain id of a person or "system". */
export function useOpsRequester(): (requester: string) => ReactNode {
  const { bots } = useBots({ includeInactive: true });
  const icon = useBotIcon();
  return useCallback((requester) => {
    const name = bots.find((bot) => bot.slug === requester)?.name ?? requester;
    return (
      <span className="inline-flex min-w-0 max-w-full items-center gap-1.5" title={name}>
        {icon(requester)}
        <span className="truncate">{name}</span>
      </span>
    );
  }, [bots, icon]);
}
