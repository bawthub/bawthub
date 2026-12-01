import ChangedFilesRow from "./ChangedFilesRow";
import ConversationChangedFilesCard from "./ConversationChangedFilesCard";
import { withAuthoritativeEvidence } from "./reconciliation";
import type {
  ChangedFilesSummary,
  CommitChangedFiles,
  ConversationChangedFilesSummary,
} from "./types";

export default function ChangedFilesTurnCard({
  summary,
  aggregate,
  otherTurns,
  loadingAggregate = false,
  sessionId = null,
  onCommit,
}: {
  summary: ChangedFilesSummary;
  aggregate?: ConversationChangedFilesSummary | null;
  otherTurns?: ConversationChangedFilesSummary | null;
  loadingAggregate?: boolean;
  sessionId?: string | null;
  onCommit?: CommitChangedFiles;
}) {
  const reconciled = withAuthoritativeEvidence(summary, aggregate);

  if (!onCommit) {
    return <ChangedFilesRow summary={reconciled} />;
  }

  return (
    <ConversationChangedFilesCard
      currentTurn={reconciled}
      aggregate={aggregate ?? null}
      otherTurns={otherTurns ?? null}
      loadingAggregate={loadingAggregate}
      sessionId={sessionId}
      onCommit={onCommit}
    />
  );
}
