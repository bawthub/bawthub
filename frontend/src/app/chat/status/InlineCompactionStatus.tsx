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
      {state && Icon && (
        <div data-compaction-state={state} className={`mt-2 flex w-fit max-w-full items-center gap-2 rounded-lg border px-3 py-2 text-body ${
          state === "failed" ? "border-amber-400/30 bg-amber-400/10 text-amber-100"
            : state === "pending" ? "border-white/15 bg-white/5 text-white/80"
              : "border-emerald-400/30 bg-emerald-400/10 text-emerald-100"
        }`}>
          <Icon aria-hidden="true" className={`h-4 w-4 shrink-0 ${state === "compacting" ? "motion-safe:animate-spin" : ""}`} />
          <span>{labels[state]}</span>
        </div>
      )}
    </div>
  );
});
