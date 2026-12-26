"use client";

import { confirmAction } from "@/lib/ui/confirmAction";
import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ChevronDown, KeyRound, Loader2, Plus } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { notify } from "@/lib/notifications/notify";
import { Notice } from "@/lib/ui";
import { AddModelDialog } from "@/app/models/AddModelDialog";
import { providerDisplayName } from "@/app/models/modelProviders";
import type { SuggestedModel } from "@/app/models/AddModelDialog";
import { ProviderAccountCard } from "@/app/providers/ProviderConnections";
import { accountsForVendor, accountsState, unclaimedModelAccounts, useProviders, type ProviderDescriptor } from "@/app/providers/useProviders";
import { Link } from "react-router-dom";
import { toolsApi, type CatalogModel, type ModelEndpoint } from "@/app/tools/api";
import { selectProviderAccessPath } from "@/app/tools/modelCatalogSelection";
import { accessLaneKind, accessLaneKindText, harnessName } from "@/app/tools/modelCatalogPresentation";
import { type BotDropTarget, BotModelDragProvider } from "@/app/tools/botModelDrag";
import { type MovableBot, useBotModelMove } from "@/app/tools/useBotModelMove";
import { type AccessLane, ModelRouteOptions, buildAccessLanes, laneInUse } from "./ProviderAccessLanes";
import { BotRouteMap } from "./BotRouteMap";
import { jobsLeftBehindNote, useJobModel } from "./jobModel";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { endpointName } from "@/app/models/endpointOptions";
import { ModelCatalogSheets } from "./ModelCatalogSheets";
import { ModelCatalogSystem } from "./ModelCatalogSystem";
import { ProviderGroup } from "./ProviderGroup";
import { useModelCatalog } from "./useModelCatalog";
import { useCatalogMutation } from "./useCatalogMutation";
import { useCatalogEditors } from "./useCatalogEditors";
import { useProviderExpansion } from "./useProviderExpansion";

const EMPTY_ACCOUNTS: ProviderDescriptor[] = [];

export default function ModelCatalogAdmin() {
  const qc = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [addProvider, setAddProvider] = useState<string | undefined>();
  const [addAccessKey, setAddAccessKey] = useState<string | undefined>();
  const [addModel, setAddModel] = useState<SuggestedModel | undefined>();
  const [managing, setManaging] = useState<{ lane: AccessLane; row: AccessLane["rows"][number] } | null>(null);
  const { providers: accountConnections, loading: accountsLoading, error: accountsError, refresh: refreshAccounts } = useProviders();
  const accounts = accountConnections ?? EMPTY_ACCOUNTS;
  const { models, accessPaths, endpoints, bots, pending, friendlyAccess, providers, pulls, laneLabels } = useModelCatalog(accounts);
  const expansion = useProviderExpansion(providers, accounts);
  const mutation = useCatalogMutation();
  const editors = useCatalogEditors(accessPaths, mutation);
  const { editCombined, editAccess, editEndpoint, newAccess, newEndpoint } = editors;
  const jobs = useJobModel();
  const move = useBotModelMove(({ tone, text }) => notify[tone](text),
    (bot, to) => jobsLeftBehindNote({ jobs, bot, to, bots, endpoints }));
  const moveJobs = async (endpoint: ModelEndpoint) => {
    try {
      await jobs.save(endpoint);
      notify.success(`Default for background jobs is now ${endpointName(endpoint)}.`);
    } catch (reason) {
      if (!serverErrorAlreadyShown(reason)) notify.error(`Default for background jobs wasn't changed. ${reason instanceof Error ? reason.message : "The save was refused."}`);
    }
  };

  // Configured providers (a model on at least one account) are listed as they
  // are; the rest sit in their own section below for adding or setting up.
  const configuredProviders = providers.filter((provider) => provider.endpoints.length > 0);
  const setupProviders = providers.filter((provider) => provider.endpoints.length === 0);
  const otherAccounts = useMemo(() => unclaimedModelAccounts(providers.map((provider) => provider.key), accounts), [providers, accounts]);

  // The options dialog is the confirmation; it refuses while bots run there.
  const removeFromLane = ({ lane, row }: { lane: AccessLane; row: AccessLane["rows"][number] }) => mutation.mutate({
    action: () => toolsApi.deleteModelEndpoint(row.route.id),
    successMessage: `${row.model.display_name || row.model.key} removed from ${lane.label}.`,
  }, { onSuccess: () => setManaging(null) });
  const openAdd = (provider?: string, accessKey?: string, model?: SuggestedModel) => { setAddProvider(provider); setAddAccessKey(accessKey); setAddModel(model); setAddOpen(true); };

  const laneOf = (route: ModelEndpoint | undefined) => {
    const access = route && accessPaths.find((item) => item.key === route.access_path_key);
    return access ? { access, label: laneLabels.get(access.key) ?? access.key, kindText: accessLaneKindText(access) } : null;
  };
  /** Said after a move onto pay-per-use access from something that isn't. */
  const billingNote = (bot: MovableBot, endpointId: number) => {
    const fromLane = laneOf(endpoints.find((route) => route.id === bot.endpoint_id));
    const toLane = laneOf(endpoints.find((route) => route.id === endpointId));
    const toKind = toLane ? accessLaneKind(toLane.access) : null;
    if (!toLane || !(toKind === "metered" || toKind === "api-key")) return undefined;
    const fromKind = fromLane ? accessLaneKind(fromLane.access) : null;
    if (fromKind === "subscription") return `${providerDisplayName(toLane.access.vendor)} will bill API usage separately from your subscription.`;
    return fromKind === toKind ? undefined : `${providerDisplayName(toLane.access.vendor)} bills this API key per use.`;
  };
  // A drop names one exact route and moves straight away; the notice names where it went.
  const requestDrop = (bot: MovableBot, target: BotDropTarget) => {
    const label = dropTargetLabel(target, models, endpoints, laneLabels);
    if (target.endpointId != null && target.endpointId === bot.endpoint_id) {
      // Two "Who runs what" rows can differ only in the program the bots run in, which a drop doesn't change.
      const harness = harnessName(bot);
      if (target.harness && target.harness !== harness) notify.info(`${bot.name} already runs ${label}, through ${harness}. A drop doesn't switch it to ${target.harness}.`);
      return;
    }
    const note = target.endpointId == null ? undefined : billingNote(bot, target.endpointId);
    void move.dropOnModel(bot, target, label, note);
  };

  const deleteCatalogModel = async (model: CatalogModel) => {
    const routeIds = new Set(endpoints.filter((endpoint) => endpoint.model_key === model.key).map((endpoint) => endpoint.id));
    const assigned = bots.filter((bot) => bot.endpoint_id != null && routeIds.has(bot.endpoint_id));
    if (assigned.length) {
      notify.error(`${model.display_name || model.key} is used by ${assigned.map((bot) => bot.name).join(", ")}. Change those bots first.`);
      return;
    }
    const routeCount = routeIds.size;
    if (await confirmAction({
      title: `Delete ${model.display_name || model.key}?`,
      description: routeCount ? `This also removes ${routeCount} runtime ${routeCount === 1 ? "route" : "routes"}.` : undefined,
      confirmLabel: "Delete model",
    })) {
      mutation.mutate({ action: async () => {
        const result = await toolsApi.deleteCatalogModel(model.key);
        const refreshed = await toolsApi.getCatalogModels();
        if (refreshed.models.some((item) => item.key === model.key)) {
          throw new Error(`${model.display_name || model.key} was restored by the compatibility catalog and was not deleted.`);
        }
        qc.setQueryData(["model-catalog", "models"], refreshed);
        return result;
      },
        successMessage: `${model.display_name || model.key} deleted.`,
      });
    }
  };

  return (
    <div className="space-y-4 pb-8">
      {pending ? (
        <div className="flex min-h-40 items-center justify-center gap-2 rounded-2xl border border-white/[0.08] bg-white/[0.025] text-body text-white/40">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading models…
        </div>
      ) : (<BotModelDragProvider bots={bots} onDrop={requestDrop}>
        <section aria-labelledby="bot-map-heading">
          <div className="mb-2 flex items-end justify-between gap-3 px-1">
            <div className="min-w-0"><h2 id="bot-map-heading" className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">Who runs what</h2><p className="mt-1 text-caption text-white/45">Each bot, its model and how it connects, then what background jobs use. <span className="pointer-coarse:hidden">Drag a bot onto another row or a model below, or click it to pick one.</span><span className="hidden pointer-coarse:inline">Tap a bot to change its model, or hold and drag it onto another row or a model below.</span></p></div>
            <span className="shrink-0 whitespace-nowrap text-caption text-white/30">{bots.length} bots</span>
          </div>
          <BotRouteMap bots={bots} endpoints={endpoints} accessPaths={accessPaths} models={models} accounts={accountConnections ?? undefined} movingSlug={move.movingSlug} onMoveBot={move.openMoveMenu} jobs={jobs} onMoveJobs={(endpoint) => void moveJobs(endpoint)} />
        </section>
        <section aria-labelledby="providers-heading">
          <div className="mb-2 flex items-end justify-between gap-3 px-1">
            <div className="min-w-0"><h2 id="providers-heading" className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">Model library</h2><p className="mt-1 text-caption text-white/45"><span className="pointer-coarse:hidden">Drag a bot onto a model, or click its name to move it.</span><span className="hidden pointer-coarse:inline">Tap a bot to move it, or hold and drag it onto a model.</span></p></div>
            <button type="button" onClick={() => openAdd()} className="inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-cyan-300/30 bg-cyan-400/12 px-3 text-caption font-medium text-cyan-100 hover:bg-cyan-400/20">
              <Plus className="h-3.5 w-3.5 shrink-0" /> Add model
            </button>
          </div>
          {accountsError ? <Notice tone="error" size="sm" className="mb-2" action={<button type="button" onClick={() => void refreshAccounts()} disabled={accountsLoading} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-red-100 hover:bg-white/10 disabled:opacity-50">{accountsLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}Retry</button>}>{accountConnections ? "Couldn't refresh provider accounts; showing the last loaded state" : "Couldn't load provider accounts, so none are shown"}: {accountsError}</Notice> : accountsLoading && !accountConnections ? <div className="mb-2 flex items-center gap-2 px-1 text-caption text-white/40"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading accounts…</div> : null}
          {[configuredProviders, setupProviders].map((group, groupIndex) => group.length ? <Fragment key={groupIndex}>
            {groupIndex === 1 ? <div className="mb-2 mt-6 px-1"><h2 className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">Add or set up a provider</h2><p className="mt-1 text-caption text-white/45">Providers with no models on an account yet.</p></div> : null}
            {/* Providers with one access pack side by side as far as the width allows, and a row that isn't full stretches its cards to fill it; one with several accesses keeps a full row for its columns. */}
            <div className="flex flex-wrap items-start gap-2">
            {group.map((provider) => {
              const isOpen = expansion.isOpen(provider);
              const lanes = buildAccessLanes(provider.accessPaths, provider.endpoints, provider.models, bots, laneLabels, pulls);
              const routed = new Set(provider.endpoints.map((endpoint) => endpoint.model_key));
              const providerAccounts = accountsForVendor(provider.key, accounts);
              return <div key={provider.key} className={clsx("min-w-0 grow", lanes.filter(laneInUse).length > 1 ? "basis-full" : "basis-[22rem]")}><ProviderGroup
                providerKey={provider.key}
                models={provider.models}
                unroutedModels={provider.models.filter((model) => !routed.has(model.key))}
                accessPaths={provider.accessPaths}
                lanes={lanes}
                botCount={lanes.reduce((total, lane) => total + lane.botCount, 0)}
                accounts={providerAccounts}
                accountsStatus={accountsState(providerAccounts)}
                onAccountsChanged={() => void refreshAccounts()}
                open={isOpen}
                accountsOpen={expansion.isRecovering(provider.key)}
                onToggle={() => expansion.toggleProvider(provider)}
                onAddSetup={(modelKey) => newEndpoint(provider.key, modelKey)}
                onAddModel={() => openAdd(provider.key)}
                onAddToLane={(access) => openAdd(access.vendor, access.key)}
                onAddDownloaded={(pull) => openAdd(provider.key, pull.access, { id: pull.model, contextLength: pull.context_length })}
                onManage={(lane, row) => setManaging({ lane, row })}
                onEditModel={editCombined}
                onDeleteModel={deleteCatalogModel}
                movingSlug={move.movingSlug}
                onMoveBot={move.openMoveMenu}
                onProviderSettings={() => {
                  const access = selectProviderAccessPath(provider.accessPaths, provider.endpoints);
                  if (access) editAccess(access);
                  else newAccess(provider.key);
                }}
              /></div>;
            })}
            </div>
          </Fragment> : null)}
          {!setupProviders.length && otherAccounts.length ? <h2 className="mb-2 mt-6 px-1 text-caption font-medium uppercase tracking-[0.14em] text-white/35">Add or set up a provider</h2> : null}
          {otherAccounts.length ? <details className="group mt-2 rounded-xl border border-white/[0.08] bg-white/[0.025]">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 px-3 text-caption text-[var(--text-secondary)] [&::-webkit-details-marker]:hidden">
              <KeyRound className="h-4 w-4 text-[var(--text-muted)]" />
              <span className="flex-1 font-medium text-[var(--text-primary)]">Other model accounts</span>
              <ChevronDown className="h-4 w-4 transition group-open:rotate-180" />
            </summary>
            <div className="space-y-2 border-t border-[var(--border-default)] p-3 sm:p-4">
              {otherAccounts.map((d) => <ProviderAccountCard key={d.id} descriptor={d} onChanged={() => void refreshAccounts()} />)}
            </div>
          </details> : null}
          <p className="mt-3 px-1 text-caption text-white/35">Provider accounts sit under each provider. Release, GitHub and search accounts are under <Link to="/settings/integrations" className="underline decoration-white/20 underline-offset-2 hover:text-white/60">Settings → Integrations</Link>. <button type="button" onClick={() => newAccess()} className="underline decoration-white/20 underline-offset-2 hover:text-white/60">Add a provider</button></p>
        </section>
      </BotModelDragProvider>)}

      <ModelCatalogSystem editors={editors} models={models} accessPaths={accessPaths} endpoints={endpoints} friendlyAccess={friendlyAccess} mutation={mutation} onDeleteModel={(model) => void deleteCatalogModel(model)} />

      {move.pickerElement}
      {managing ? <ModelRouteOptions lane={managing.lane} row={managing.row} removing={mutation.isPending}
        onEditModel={() => { const { row } = managing; setManaging(null); editCombined(row.model, endpoints.filter((route) => route.model_key === row.model.key)); }}
        onRouteSettings={() => { const { row } = managing; setManaging(null); editEndpoint(row.route); }}
        onRemove={() => removeFromLane(managing)}
        onClose={() => setManaging(null)} /> : null}
      <AddModelDialog open={addOpen} onClose={() => setAddOpen(false)} suggestedProvider={addProvider} suggestedAccessKey={addAccessKey} suggestedModel={addModel} lockAccess={Boolean(addAccessKey)} lockedAccessLabel={addAccessKey ? laneLabels.get(addAccessKey) : undefined} targetLabel="the model library" onAdded={async () => { await Promise.all([qc.invalidateQueries({ queryKey: ["model-catalog"] }), qc.invalidateQueries({ queryKey: ["models"] })]); }} />
      <ModelCatalogSheets editors={editors} models={models} accessPaths={accessPaths} />
    </div>
  );
}

/** The drop's name in notices: "Opus 5.5", or "Opus 5.5 · Claude account 2" for a route. */
function dropTargetLabel({ modelKey, endpointId }: BotDropTarget, models: CatalogModel[], endpoints: ModelEndpoint[], laneLabels: ReadonlyMap<string, string>): string {
  const model = models.find((item) => item.key === modelKey);
  const name = model?.display_name || modelKey;
  const route = endpointId == null ? undefined : endpoints.find((item) => item.id === endpointId);
  if (!route) return name;
  return `${name} · ${laneLabels.get(route.access_path_key) ?? route.access_path_key}`;
}
