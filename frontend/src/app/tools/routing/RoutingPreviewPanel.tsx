import { useQuery } from "@tanstack/react-query";
import { Loader2, Route } from "lucide-react";
import { candidateActivity, routingKey, routingPreview, type RoutingPreviewInput } from "./api";
import { RoutingBotLabel } from "./RoutingBotLabel";

export function RoutingPreviewPanel({ user, input, disabled = false, configurationVersion = 0 }: {
  user: string; input: RoutingPreviewInput; disabled?: boolean; configurationVersion?: number;
}) {
  // Changing any input/owner/config selects another cache entry. Late replies cannot
  // appear under a different model or conversation policy. Preview never sends.
  const query = useQuery({
    queryKey: [...routingKey(user), "preview", input, configurationVersion],
    queryFn: ({ signal }) => routingPreview(user, input, signal),
    enabled: false, retry: false,
  });
  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-body text-cyan-200 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40"
        disabled={!user || disabled || query.isFetching} onClick={() => void query.refetch()}>
        {query.isFetching ? <Loader2 size={16} className="animate-spin" /> : <Route size={16} />}Preview selection
      </button>
      <span className="text-caption text-white/60">Read-only · no message is sent</span>
    </div>
    {query.error && <p role="alert" className="break-words text-body text-red-200">{query.error.message}</p>}
    {!disabled && query.data && <div className="space-y-3 rounded-lg border border-sky-200/15 p-3" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2 text-body">
        <span className="text-white/60">{query.data.state === "selected" ? "Would route to" : "No matching bot"}</span>
        {query.data.selected_bot_id && <RoutingBotLabel botId={query.data.selected_bot_id} />}
      </div>
      <p className="text-body text-white/70">{query.data.reason.replaceAll("_", " ")}</p>
      {query.data.selected_bot_id && <p className="break-words text-caption text-white/60">Resolved model: {query.data.candidates.find((candidate) => candidate.bot_id === query.data?.selected_bot_id)?.model_ref ?? (query.data.model_endpoint_id ? `endpoint ${query.data.model_endpoint_id}` : "Not reported")}</p>}
      <details className="text-body">
        <summary className="min-h-11 cursor-pointer py-3 text-white/60">Ranking and exclusions</summary>
        <ol className="space-y-2">{query.data.candidates.map((candidate) => <li key={candidate.bot_id} className="flex flex-col gap-1 rounded-md bg-white/[0.025] p-2 sm:flex-row sm:items-center sm:justify-between">
          <RoutingBotLabel botId={candidate.bot_id} />
          <span className="text-caption text-white/60">{candidateActivity(candidate)}{candidate.eligible ? candidate.available ? " · available" : " · will queue" : ""}</span>
        </li>)}</ol>
      </details>
      <p className="text-caption text-white/50">Availability is checked again when a message is actually routed.</p>
    </div>}
  </div>;
}
