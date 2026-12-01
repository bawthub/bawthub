import { Link } from "react-router-dom";
import { selectedEndpointId } from "./api";
import { useRoutingConfig, useRoutingModels } from "./useRouting";
import { RoutingBotLabel } from "./RoutingBotLabel";
import { RoutingPreviewPanel } from "./RoutingPreviewPanel";

/** Schedule target scope only; never mutates bot participation or personal sessions. */
export function AutoRouteTarget({ user, candidates, onChange, model, disabled = false }: {
  user: string; candidates: string[] | null; onChange: (value: string[] | null) => void;
  model: string | null; disabled?: boolean;
}) {
  const config = useRoutingConfig(user);
  const catalog = useRoutingModels("schedule");
  const options = config.data?.candidates ?? [];
  const available = options.filter((item) => item.enabled && item.configurable);
  const visible = options.filter((item) => item.enabled || candidates?.includes(item.bot_id));
  const missing = (candidates ?? []).filter((id) => !options.some((item) => item.bot_id === id));
  const endpoint = selectedEndpointId(model, catalog.endpoints);
  const missingModel = !!model && endpoint === null;
  function toggle(bot: string, checked: boolean) {
    onChange(checked ? [...new Set([...(candidates ?? []), bot])] : (candidates ?? []).filter((id) => id !== bot));
  }
  return <div className="space-y-3 min-w-0">
    <p className="text-body text-white/60">Oldest message first · {config.isPending ? "Loading eligibility…" : config.isError ? "Eligibility unavailable" : `${available.length} bots opted in`}. The recipient is selected when the occurrence is prepared.</p>
    <label className="schedule-check"><input type="checkbox" checked={candidates === null} disabled={disabled} onChange={(event) => onChange(event.target.checked ? null : [])} />Use all opted-in bots</label>
    {candidates !== null && <div className="space-y-2">
      <p className="text-caption text-white/60">Narrow this schedule’s pool. This does not opt any bot into auto-routing.</p>
      {visible.map((candidate) => <label key={candidate.bot_id} className="flex min-h-11 items-center gap-3 rounded-lg border border-white/10 p-2">
        <input type="checkbox" checked={candidates.includes(candidate.bot_id)} disabled={disabled || (!candidate.enabled && !candidates.includes(candidate.bot_id)) || (!candidate.configurable && !candidates.includes(candidate.bot_id))}
          aria-label={`Include ${candidate.bot_id} in this schedule`} onChange={(event) => toggle(candidate.bot_id, event.target.checked)} />
        <RoutingBotLabel botId={candidate.bot_id} />
        {!candidate.enabled && <span className="text-caption text-amber-200">No longer opted in</span>}
      </label>)}
      {missing.map((id) => <div key={id} className="flex min-h-11 items-center justify-between gap-3"><RoutingBotLabel botId={id} /><button type="button" disabled={disabled} className="min-h-11 text-body text-amber-200 underline" onClick={() => toggle(id, false)}>Remove unavailable bot</button></div>)}
      {!candidates.length && <p role="alert" className="text-body text-amber-200">Choose at least one bot, or use all opted-in bots.</p>}
    </div>}
    {config.error && <p role="alert" className="schedule-error">{config.error.message}</p>}
    {missingModel && <p role="alert" className="text-body text-amber-200">Choose an available model route to preview, or use the bot default. An ambiguous legacy model alias cannot be previewed.</p>}
    <Link className="inline-flex min-h-11 items-center text-body text-cyan-200 underline" to="/ops/automation" target="_blank" rel="noreferrer">Manage bot eligibility</Link>
    <RoutingPreviewPanel user={user} configurationVersion={config.dataUpdatedAt}
      disabled={disabled || config.isPending || config.isError || missingModel || candidates?.length === 0}
      input={{ candidate_bot_ids: candidates, model_endpoint_id: endpoint, session_policy: "continue", scope: "schedule" }} />
  </div>;
}
