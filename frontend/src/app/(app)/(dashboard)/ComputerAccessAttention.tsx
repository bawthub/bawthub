"use client";

import { ArrowUpRight } from "lucide-react";
import Link from "@/lib/AppLink";
import ComputerAccessRow from "@/app/computerAccess/ComputerAccessRow";
import type { WaitingRequest } from "@/app/computerAccess/useAccessState";
import { TEXT_LINK } from "@/app/start/styles";
import { approvalConversationHref } from "@/app/chat/approvalSummary";
import { TaskLink } from "@/app/tasks/TaskLink";
import { TaskTag } from "@/app/tasks/TaskTag";
import { BotChip } from "@/lib/bots/BotChip";
import { getPalette } from "@/lib/botColorUtils";
import { ACCESS_PART } from "@/lib/computerAccess";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useBots } from "@/lib/useBots";

/** TASK-4785: computer access while it needs a person, and who waits on it (TASK-4520). */
export default function ComputerAccessAttention({ requests }: { requests: readonly WaitingRequest[] }) {
  const { bots } = useBots({ includeInactive: true });
  const colors = useBotColors();
  return (
    <div>
      <ComputerAccessRow notNow />
      {requests.length > 0 && (
        <ul aria-label="Bots waiting for access" className="mt-1 px-4">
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
      )}
    </div>
  );
}
