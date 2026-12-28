"use client";

import { ArrowUpRight } from "lucide-react";
import Link from "@/lib/AppLink";
import ComputerAccess from "@/app/start/ComputerAccess";
import { TEXT_LINK } from "@/app/start/styles";
import { useComputerAccess } from "@/app/start/useComputerAccess";
import { approvalConversationHref } from "@/app/chat/approvalSummary";
import { TaskLink } from "@/app/tasks/TaskLink";
import { TaskTag } from "@/app/tasks/TaskTag";
import { BotChip } from "@/lib/bots/BotChip";
import { getPalette } from "@/lib/botColorUtils";
import { ACCESS_PART, type ComputerAccessRequest } from "@/lib/computerAccess";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useBots } from "@/lib/useBots";

type Waiting = ComputerAccessRequest & { mine: boolean };

/** The requests this person can act on: what they were asked, and for an admin everyone's. */
export function useWaitingForComputer(): Waiting[] {
  const { access, mine } = useComputerAccess();
  return (access?.canManage ? access.requests : mine).map((request) => ({ ...request, mine: mine.includes(request) }));
}

/** TASK-4520: who waits to use this computer, and the same yes or not now as in chat. */
export default function ComputerAccessAttention({ requests }: { requests: readonly Waiting[] }) {
  const { bots } = useBots({ includeInactive: true });
  const colors = useBotColors();
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <h3 className="text-body font-medium text-white/90">Asked to use this computer</h3>
      <ul className="mb-3 border-b border-white/10 pb-2">
        {requests.map((request) => {
          const bot = bots.find((b) => b.slug === request.botId);
          const name = bot?.name ?? request.botId;
          return (
            <li key={`${request.botId} ${request.userId} ${request.task}`} className="flex min-h-11 items-center gap-2 text-body">
              <BotChip name={name} palette={getPalette(colors, bot?.display_color ?? bot?.color)} avatar={bot?.avatar}
                avatarRender={bot?.avatar_render} size="sm" uppercase={false} truncateName title={name} className="min-w-0" />
              {request.task && <TaskLink taskRef={request.task} aria-label={`Open ${request.task}`} className="inline-flex min-h-11 shrink-0 items-center no-underline"><TaskTag shortId={request.task} /></TaskLink>}
              {request.mine && request.messageId && (
                <Link href={`${approvalConversationHref(request.botId, request.messageId)}&part=${ACCESS_PART}`} aria-label={`Message where ${name} asked`}
                  className={`ml-auto inline-flex min-h-11 shrink-0 items-center gap-1 ${TEXT_LINK}`}>
                  Message<ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              )}
            </li>
          );
        })}
      </ul>
      <ComputerAccess place="home" turnIds={requests.filter(({ mine }) => mine).map(({ turnId }) => turnId)} />
    </div>
  );
}
