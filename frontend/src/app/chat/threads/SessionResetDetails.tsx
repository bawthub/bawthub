"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { useAppStore } from "@/app/useAppStore";
import { SessionDetailsDialog } from "./SessionDetailsDialog";
import { fetchSessionDetails, hasRecordedContinuity, sessionDetailsUrl } from "./sessionDetailsApi";

/** Resolve the receipt's owning session before offering its continuity viewer.
 * Only fetch one source here; the dialog owns full transcript pagination.
 */
export function SessionResetDetails({ botId, messageId }: { botId: string; messageId: string }) {
  const userId = useAppStore((state) => state.selectedUser) || null;
  // Scope open state too: changing the displayed user/message must not open
  // another session's viewer when that identity's availability query resolves.
  const identity = JSON.stringify([botId, userId, messageId]);
  const [requested, setRequested] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["message-session-continuity", botId, userId, messageId],
    queryFn: ({ signal }) => fetchSessionDetails(sessionDetailsUrl({ messageId, botId, userId, limit: 1 }), signal),
    staleTime: 30_000,
    retry: 1,
  });
  // No placeholder row, loading flash, or dead-end action for empty/legacy resets.
  if (!hasRecordedContinuity(query.data)) return null;
  return <>
    <button type="button"
      className="p-0.5 rounded text-white/30 hover:text-white/70 transition-colors focus-visible:outline-2 focus-visible:outline-sky-300"
      aria-label="View restored messages and session details" title="View restored messages and session details" aria-haspopup="dialog"
      onClick={() => setRequested(identity)}>
      <BookOpen className="w-3 h-3" aria-hidden="true" />
    </button>
    {requested === identity && query.data ? <SessionDetailsDialog sessionId={query.data.session.id} botId={botId} userId={userId} open onClose={() => setRequested(null)} /> : null}
  </>;
}
