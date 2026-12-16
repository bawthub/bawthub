import { memo, useMemo } from "react";
import { Check, CircleAlert, Clock3, LoaderCircle } from "lucide-react";
import type { Message } from "../messageTypes";
import { useExternalTurnRegistry } from "../threads/externalTurnRegistry";
import { selectInlineCompaction, useInlineCompactions } from "./inlineCompaction";

type CompactionState = "compacting" | "pending" | "success" | "failed";

const labels: Record<CompactionState, string> = {
  compacting: "Compacting conversation…",
  pending: "Compaction result pending",
  success: "Conversation compacted",
  failed: "Conversation compaction failed",
};
const icons = { compacting: LoaderCircle, pending: Clock3, success: Check, failed: CircleAlert };

/** Settled compaction recorded on an assistant turn's persisted usage, or null. */
export function messageCompactionOutcome(message: Message): "success" | "failed" | null {
  const usage = message.role === "assistant" ? message.tokenUsage : undefined;
  if (usage?.context_action !== "compact") return null;
  return usage.context_action_outcome === "failed" ? "failed" : "success";
}

/** TASK-3279: % of the compact size that made this turn start a fresh session, or null. */
export function messageAutoNewPercent(message: Message): number | null {
  const usage = message.role === "assistant" ? message.tokenUsage : undefined;
  if (usage?.context_action !== "auto_new") return null;
  return typeof usage.context_action_percent === "number" ? usage.context_action_percent : 0;
}

/** Same chip as a settled compaction, naming the fresh session and why. */
export function AutoNewChip({ percent }: { percent: number }) {
  const label = percent > 0
    ? `Started a fresh session (context was at ${percent}% of compact size)`
    : "Started a fresh session";
  return (
    <div className="mt-2 flex justify-center">
      <div data-auto-new={percent} title={label}
        className="flex min-w-0 max-w-full items-center gap-1.5 rounded-2xl border border-emerald-400/30 bg-emerald-500/[0.06] px-3 py-1.5 text-caption font-semibold text-emerald-300/90">
        <Check aria-hidden="true" className="h-3 w-3 shrink-0" />
        {/* Wraps on phones: the percentage and its reason must both read. */}
        <span className="min-w-0 text-center">{label}</span>
      </div>
    </div>
  );
}

/** Same centred event chip as approval results (ApprovalContinuationCard). */
export function CompactionChip({ state }: { state: CompactionState }) {
  const Icon = icons[state];
  return (
    <div className="mt-2 flex justify-center">
      <div data-compaction-state={state} className={`flex min-w-0 max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-caption font-semibold ${
        state === "failed" ? "border-amber-400/30 bg-amber-500/[0.06] text-amber-300/90"
          : state === "pending" ? "border-white/15 bg-white/[0.04] text-white/60"
            : state === "compacting" ? "border-sky-400/30 bg-sky-500/[0.06] text-sky-300/90"
              : "border-emerald-400/30 bg-emerald-500/[0.06] text-emerald-300/90"
      }`}>
        <Icon aria-hidden="true" className={`h-3 w-3 shrink-0 ${state === "compacting" ? "motion-safe:animate-spin" : ""}`} />
        <span className="truncate">{labels[state]}</span>
      </div>
    </div>
  );
}

/** Live, unsettled compaction below the transcript. Once settled, the result is
 *  a timeline row under the compacting reply (messageCompactionOutcome), so it
 *  scrolls away with the conversation instead of staying pinned here. */
export const InlineCompactionStatus = memo(function InlineCompactionStatus({
  botId, sessionId, messages,
}: { botId: string; sessionId: string | null; messages: readonly Message[] }) {
  const ids = useMemo(() => messages.flatMap((message) => message.role === "user" && message.id ? [message.id] : []), [messages]);
  const visibleUserIds = useMemo(() => new Set(ids), [ids]);
  const threads = useExternalTurnRegistry((store) => store.turnsByThread);
  const state = useInlineCompactions(({ entries }) => selectInlineCompaction(
    entries, threads, botId, sessionId, visibleUserIds, ids.at(-1),
  )?.state);
  const live = state === "compacting" || state === "pending" ? state : null;
  // Keep the polite live region mounted before the first update. Repeated
  // phase frames do not change its text or remount it.
  return (
    <div role="status" aria-atomic="true">
      {live && <CompactionChip state={live} />}
    </div>
  );
});
