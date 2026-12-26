import { ShieldCheck, ShieldQuestion } from "lucide-react";
import { BotChip } from "@/lib/bots/BotChip";
import { useRelayParty } from "./InterBotRelay";
import NotificationTitleRow from "./NotificationTitleRow";
import { approvalHistoryEntry, type ApprovalHistoryRow, type ApprovalNotice } from "./approvalHistory";

/** Read-only notice content. Pending decisions stay in the pinned section;
 * an approval decision is not a claim that its operation ran successfully. */
export default function ApprovalHistoryContent({ item, rows, createdAt }: {
  item: ApprovalNotice;
  rows: readonly ApprovalHistoryRow[];
  createdAt: string;
}) {
  const party = useRelayParty(item.botId);
  const entry = approvalHistoryEntry(item, rows);
  const Icon = entry.resolved ? ShieldCheck : ShieldQuestion;
  return (
    <>
      <NotificationTitleRow at={createdAt} timeLabel="Requested"
        className={`gap-1.5 font-semibold ${entry.pending ? "text-amber-100" : "text-white/85"}`}>
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{entry.status}</span>
      </NotificationTitleRow>
      <div className="mt-1 break-words font-mono text-caption text-white/80 [overflow-wrap:anywhere]">{entry.context}</div>
      <div className="mt-1 flex min-w-0 items-center gap-1.5">
        <BotChip name={party.name} palette={party.palette} avatar={party.bot?.avatar}
          avatarRender={party.bot?.avatar_render} size="xs" uppercase={false} />
        <span className="min-w-0 text-caption text-white/55">
          requested{entry.requestId && <> · <span className="font-mono" title={entry.requestId}>{entry.requestId.slice(-8)}</span></>}
        </span>
      </div>
      <div className="mt-0.5 break-words text-caption text-white/55">
        {entry.resolved
          ? `Approval history${entry.resolver ? ` · Decided by ${entry.resolver}` : ""}`
          : entry.pending ? "Open to review this request" : "Approval notice · Open to check current status"}
      </div>
    </>
  );
}
