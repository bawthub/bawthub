"use client";

import { useBots } from "@/lib/useBots";
import type { ComputerAccessRequest } from "@/lib/computerAccess";
import { useComputerAccess } from "@/app/start/useComputerAccess";
import { accessKind, accessWording, listNames } from "./wording";

export type WaitingRequest = ComputerAccessRequest & { mine: boolean };

/** The switch in words, and the bots waiting on it that this person can act on. */
export function useAccessState() {
  const computer = useComputerAccess();
  const { access, mine, tried } = computer;
  const { bots } = useBots({ includeInactive: true });
  const kind = access ? accessKind(access) : null;
  // An admin decides for everyone; anyone else sees only what they were asked.
  const waiting: WaitingRequest[] = (access?.canManage ? access.requests : mine)
    .map((request) => ({ ...request, mine: mine.includes(request) }));
  const names = [...new Set(waiting.map(({ botId }) => bots.find((bot) => bot.slug === botId)?.name ?? botId))];
  return {
    ...computer, kind, waiting,
    /** The waiting bots, as in "Rook and Ada"; null when none wait. */
    who: names.length > 0 ? listNames(names) : null,
    many: names.length > 1,
    words: accessWording(access?.host),
    /** Read, or couldn't be. */
    read: tried,
    /** Home shows it: an admin has a choice to make, or a bot asked this person. */
    needsPerson: waiting.length > 0 || (access?.canManage === true && (kind === "fresh" || kind === "legacy")),
  };
}
