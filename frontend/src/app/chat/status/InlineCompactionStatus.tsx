import { memo, useMemo } from "react";
import { Check, CircleAlert, Clock3, LoaderCircle } from "lucide-react";
import type { Message } from "../messageTypes";
import { useExternalTurnRegistry } from "../threads/externalTurnRegistry";
import { selectInlineCompaction, useInlineCompactions } from "./inlineCompaction";

const labels = {
  compacting: "Compacting conversation…",
  pending: "Compaction result pending",
  success: "Conversation compacted",
  failed: "Conversation compaction failed",
};
const icons = { compacting: LoaderCircle, pending: Clock3, success: Check, failed: CircleAlert };

export const InlineCompactionStatus = memo(function InlineCompactionStatus({
  botId, sessionId, messages,
}: { botId: string; sessionId: string | null; messages: readonly Message[] }) {
  const ids = useMemo(() => messages.flatMap((message) => message.role === "user" && message.id ? [message.id] : []), [messages]);
  const visibleUserIds = useMemo(() => new Set(ids), [ids]);
  const threads = useExternalTurnRegistry((store) => store.turnsByThread);
  const state = useInlineCompactions(({ entries }) => selectInlineCompaction(
    entries, threads, botId, sessionId, visibleUserIds, ids.at(-1),
  )?.state);
  const Icon = state && icons[state];
  // Keep the polite live region mounted before the first update. Repeated
  // phase frames do not change its text or remount it.
  return (
    <div role="status" aria-atomic="true">
      {/* Same centred event chip as approval results (ApprovalContinuationCard). */}
      {state && Icon && (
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
      )}
    </div>
  );
});
