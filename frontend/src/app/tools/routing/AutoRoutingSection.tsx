import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Route } from "lucide-react";
import { Link } from "react-router-dom";
import { useAppStore } from "@/lib/useAppStore";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { ModelSelect } from "@/app/models/ModelSelect";
import { routingKey, selectedEndpointId, setRoutingEligibility, type RoutingSessionPolicy } from "./api";
import { useRoutingConfig, useRoutingModels } from "./useRouting";
import { RoutingBotChips } from "./RoutingBotChips";
import { RoutingPreviewPanel } from "./RoutingPreviewPanel";

function UserAutoRouting({ user, isAdmin }: { user: string; isAdmin: boolean }) {
  const config = useRoutingConfig(user);
  const catalog = useRoutingModels();
  const client = useQueryClient();
  const [model, setModel] = useState<string | null>(null);
  const [policy, setPolicy] = useState<RoutingSessionPolicy>("continue");
  const saveLock = useRef(false);
  const mutation = useMutation({
    mutationFn: ({ botId, enabled }: { botId: string; enabled: boolean }) => setRoutingEligibility(user, botId, enabled),
    onSuccess: () => client.invalidateQueries({ queryKey: routingKey(user) }),
  });
  async function toggle(botId: string, enabled: boolean) {
    if (saveLock.current) return;
    saveLock.current = true;
    try { await mutation.mutateAsync({ botId, enabled }); }
    catch { /* The mutation's inline error keeps the previous confirmed setting. */ }
    finally { saveLock.current = false; }
  }
  const endpoint = selectedEndpointId(model, catalog.endpoints);
  const missingModel = !!model && endpoint === null;
  const candidates = config.data?.candidates ?? [];
  const enabledCount = candidates.filter((item) => item.enabled).length;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2 text-body text-white/60">
      <span className="flex-1">{config.data ? `${enabledCount} opted in` : config.isPending ? "Loading eligibility" : "Eligibility unavailable"} · oldest message first</span>
      <button type="button" aria-label="Refresh routing eligibility" disabled={config.isFetching || mutation.isPending}
        className="grid min-h-11 min-w-11 place-items-center rounded-lg hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40"
        onClick={() => void client.invalidateQueries({ queryKey: routingKey(user) })}><RefreshCw size={16} className={config.isFetching ? "animate-spin" : ""} /></button>
    </div>
    {config.isPending && <p role="status" className="text-body text-white/60">Loading routing eligibility…</p>}
    {config.error && <p role="alert" className="text-body text-red-200">{config.data ? `Could not refresh eligibility: ${config.error.message} The list may be out of date.` : `Couldn't load eligibility: ${config.error.message}`}</p>}
    {mutation.error && <p role="alert" className="text-body text-red-200">Could not save eligibility: {mutation.error.message}</p>}
    {!!candidates.length && <RoutingBotChips candidates={candidates} disabled={mutation.isPending || config.isError} readOnly={!isAdmin}
      onToggle={(botId, enabled) => void toggle(botId, enabled)} />}
    {config.data && !config.error && !candidates.length && <p className="text-body text-white/60">No configurable bots are available for this user.</p>}
    {config.data && !!candidates.length && enabledCount === 0 && <p className="text-body text-white/60">Auto-routing is inactive until {isAdmin ? "you opt in at least one bot" : "a bot is opted in"}.</p>}
    <details className="rounded-lg border border-sky-200/15 px-3">
      <summary className="min-h-11 cursor-pointer py-3 text-body text-white/80">Preview a routing decision</summary>
      <div className="space-y-4 pb-3">
        <p className="text-body text-white/60">These choices only affect this preview. Each automation supplies its own model and conversation policy.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-2"><span className="text-body text-white/70">Model</span>
            <ModelSelect value={model ?? ""} onChange={(value) => setModel(value || null)} models={catalog.models} allBackends
              includeNone disabled={catalog.isPending || catalog.isError} placeholder="Selected bot’s default"
              footerNote="This message only. The router filters bots for compatibility; saved bot defaults are unchanged." />
            {model && <button type="button" onClick={() => setModel(null)} className="min-h-11 text-body text-cyan-200 underline">Use bot default</button>}
          </div>
          <label className="block min-w-0 space-y-2 text-body text-white/70"><span>Conversation continuity</span>
            <select value={policy} onChange={(event) => setPolicy(event.target.value as RoutingSessionPolicy)}
              className="min-h-11 w-full rounded-lg border border-white/15 bg-slate-900 px-3 text-reading text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300">
              <option value="continue">Continue conversation</option><option value="reset_retain_history">New session · retain history</option><option value="reset_without_history">New session · clean context</option>
            </select>
          </label>
        </div>
        {catalog.error && <p role="alert" className="text-body text-red-200">Could not load models: {catalog.error.message}</p>}
        {missingModel && <p role="alert" className="text-body text-amber-200">The selected model route is unavailable. Choose another route or use the bot default.</p>}
        <RoutingPreviewPanel user={user} configurationVersion={config.dataUpdatedAt} disabled={!config.data || config.isError || mutation.isPending || missingModel}
          input={{ model_endpoint_id: endpoint, session_policy: policy, scope: "personal" }} />
      </div>
    </details>
    <p className="text-caption text-white/50">Available bots are preferred; if all are busy, the message waits in the existing queue. Active work is never interrupted. <Link className="text-cyan-200 underline" to="/ops/schedules">Manage scheduled messages</Link></p>
  </div>;
}
export default function AutoRoutingSection() {
  const user = useAppStore((state) => state.selectedUser);
  const isAdmin = useIsAdmin();
  return <section aria-labelledby="auto-routing-heading" className="space-y-3 rounded-xl border border-sky-200/15 p-3 sm:p-4">
    <header className="flex items-start gap-3"><Route size={18} className="mt-1 shrink-0 text-cyan-200" /><div>
      <h2 id="auto-routing-heading" className="font-semibold text-white/90">Message auto-routing</h2>
      <p className="mt-1 text-body text-white/60">{isAdmin ? "Choose which bots automation may use." : "The bots automation may use."} The least recently active compatible bot gets the next message.</p>
    </div></header>
    {user ? <UserAutoRouting key={user} user={user} isAdmin={isAdmin} /> : <p className="text-body text-white/60">Select a user in the app menu to manage auto-routing.</p>}
  </section>;
}
