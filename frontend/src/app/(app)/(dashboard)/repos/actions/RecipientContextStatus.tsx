import { useQuery } from "@tanstack/react-query";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { fetchRecipientContext, recipientContextText } from "./recipientContext";

const statusLabels = { healthy: "Healthy", warning: "Filling up", critical: "Near limit", unknown: "Unknown" };
const statusColors = { healthy: "text-emerald-200", warning: "text-amber-200", critical: "text-rose-200", unknown: "text-white/60" };

export default function RecipientContextStatus({ botId, userId }: { botId: string; userId: string }) {
  const enabled = Boolean(botId && userId.trim());
  const query = useQuery({
    queryKey: ["agent-context", "health", botId, userId],
    queryFn: ({ signal }) => fetchRecipientContext(botId, userId, signal),
    enabled,
    staleTime: 0,
    // No timer: this bot's turn end or session reset refetches below, and
    // app:resync repairs anything missed (TASK-1184).
    retry: false,
  });
  useLiveRefresh(() => { void query.refetch(); }, {
    enabled,
    windowEvents: ["app:turn-complete", "app:session-reset"],
    accept: (detail) => {
      const bot = (detail as { bot_id?: unknown } | null)?.bot_id;
      return typeof bot !== "string" || bot === botId;
    },
  });
  // Never show another recipient's cached values or make unavailable usage look empty.
  const data = enabled && !query.isError ? query.data : undefined;
  const text = data ? recipientContextText(data) : null;
  const observed = data?.usage_observed_at ? new Date(data.usage_observed_at) : null;
  const validObserved = observed && Number.isFinite(observed.getTime()) ? observed : null;
  return (
    <div role="status" aria-live="polite" aria-label={`Current conversation context${botId ? ` for @${botId}` : ""}`}
      className="min-w-0 space-y-1 pl-7 text-caption sm:pl-0 sm:text-right">
      <div className="text-white/60">Current context{data?.session_id && text && (
        <span className={`ml-2 ${statusColors[data.state]}`}>{statusLabels[data.state]}</span>
      )}</div>
      <div className="break-words font-mono tabular-nums text-white/85">
        {!enabled ? "Select a recipient" : query.isError ? "Context unavailable" : text?.usage ?? "Checking context…"}
      </div>
      {text && <div className="text-white/60">{text.detail}</div>}
      {validObserved && <div title={validObserved.toLocaleString()} className="text-white/60">
        Latest report · {validObserved.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
      </div>}
    </div>
  );
}
