"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAppStore } from "@/lib/useAppStore";
import { busyClick } from "@/lib/pressFeedback";
import ApprovalHistoryContent from "../notifications/ApprovalHistoryContent";
import { loadApprovalHistory } from "../notifications/approvalHistory";
import { addApprovalRow } from "./approvalHost";
import { approvalGeneration } from "./approvalHydrationGuard";
import ApprovalLoading from "./ApprovalLoading";

/**
 * What the approval popup shows while it has no card for its request: the
 * decision, so a link opened late still answers "what happened?" (TASK-4267).
 * A request that turns out to be waiting gets its card from the same read.
 */
export default function DecidedApproval({ botId, requestId }: { botId: string; requestId: string }) {
  const user = useAppStore((s) => s.selectedUser) || "";
  const { data, isFetching, isError, refetch } = useQuery({
    queryKey: ["approval-decision", user, botId, requestId],
    queryFn: async () => {
      // A decision made during the read makes a waiting row old: read again,
      // so it can't bring the card back.
      for (;;) {
        const asOf = approvalGeneration(botId);
        const row = (await loadApprovalHistory(user, botId)).find((r) => r.id === requestId && r.bot_id === botId) ?? null;
        if (row?.status !== "pending" || asOf === approvalGeneration(botId)) return row;
      }
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  // The popup swaps to the card.
  const waiting = !isFetching && data?.status === "pending" ? data : null;
  useEffect(() => {
    if (waiting) addApprovalRow(botId, waiting);
  }, [botId, waiting]);

  if (isFetching || waiting) return <ApprovalLoading />;
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-caption text-white/55">
      {isError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
          <span>Couldn&apos;t load this approval.</span>
          <button type="button" onClick={(event) => busyClick(event, () => refetch())}
            className="min-h-11 rounded-md border border-white/10 px-3 text-white/80 transition-colors hover:bg-white/10">
            Try again
          </button>
        </div>
      ) : data ? (
        <ApprovalHistoryContent rows={[data]} createdAt={data.created_at ?? ""}
          item={{ botId, title: "Tool approval", body: null, metadata: { requestId } }} />
      ) : (
        <p className="italic">This approval is no longer awaiting a decision.</p>
      )}
    </div>
  );
}
