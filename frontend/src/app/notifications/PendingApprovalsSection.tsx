"use client";

import { ChevronRight, ShieldAlert } from "lucide-react";
import { BotChip } from "@/lib/bots/BotChip";
import { baseToolName } from "../chat/approvalSummary";
import { useRelayParty } from "./InterBotRelay";
import { approvalAge, approvalRowText, type PendingApprovalEntry } from "./pendingApprovals";

function ApprovalRow({ entry, onOpen }: { entry: PendingApprovalEntry; onOpen: () => void }) {
  const party = useRelayParty(entry.botId);
  const { approval } = entry;
  const age = approvalAge(approval.receivedAt);
  const text = approvalRowText(approval);
  return (
    <button
      type="button"
      onClick={onOpen}
      title={age ? `${text}\nRequested ${age.exact}` : text}
      className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-amber-300/[0.10] focus-visible:outline-2 focus-visible:outline-amber-300"
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <BotChip name={party.name} palette={party.palette} avatar={party.bot?.avatar}
            avatarRender={party.bot?.avatar_render} size="xs" uppercase={false} />
          <span className="truncate text-caption font-semibold uppercase tracking-wider text-amber-200/80">
            {baseToolName(approval.toolName)}
          </span>
          {age && (
            <time dateTime={age.iso} title={`Requested ${age.exact}`}
              className="ml-auto shrink-0 font-mono text-caption tabular-nums text-amber-100/70">
              {age.relative} · {age.clock}
            </time>
          )}
        </div>
        <div className="mt-0.5 line-clamp-2 break-words font-mono text-caption text-amber-50/90">{text}</div>
      </div>
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-amber-200/60" aria-hidden="true" />
    </button>
  );
}

/**
 * Pinned top-of-bell list of approvals still waiting on the user (TASK-1363).
 * Read from the approval store, so "Mark all" and modal dismissal never hide it.
 */
export default function PendingApprovalsSection({ entries, onOpen, catalogBatches = 0, onOpenCatalog }: {
  entries: readonly PendingApprovalEntry[];
  onOpen: (entry: PendingApprovalEntry) => void;
  /** Pending ops catalog edit batches (TASK-2713); one row opens Approvals. */
  catalogBatches?: number;
  onOpenCatalog?: () => void;
}) {
  if (entries.length === 0 && catalogBatches === 0) return null;
  return (
    <section aria-labelledby="bell-waiting-on-you" className="mb-1.5 rounded-lg border border-amber-300/35 bg-amber-400/[0.10] p-1">
      <h3 id="bell-waiting-on-you" className="flex items-center gap-1.5 px-1.5 pb-0.5 pt-1 text-caption font-semibold uppercase tracking-[0.12em] text-amber-200">
        <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
        Waiting on you
        <span className="ml-auto rounded-full bg-amber-400/25 px-1.5 text-caption tabular-nums text-amber-100">{entries.length + catalogBatches}</span>
      </h3>
      <ul className="space-y-0.5">
        {catalogBatches > 0 && (
          <li>
            <button
              type="button"
              onClick={onOpenCatalog}
              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-amber-300/[0.10] focus-visible:outline-2 focus-visible:outline-amber-300"
            >
              <span className="min-w-0 flex-1 truncate text-caption font-semibold uppercase tracking-wider text-amber-200/80">
                {catalogBatches} catalog edit{catalogBatches === 1 ? "" : "s"} to approve
              </span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-amber-200/60" aria-hidden="true" />
            </button>
          </li>
        )}
        {entries.map((entry) => (
          <li key={`${entry.botId}:${entry.approval.requestId}`}>
            <ApprovalRow entry={entry} onOpen={() => onOpen(entry)} />
          </li>
        ))}
      </ul>
    </section>
  );
}
