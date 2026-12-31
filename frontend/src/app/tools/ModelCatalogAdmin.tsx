"use client";

import { confirmAction } from "@/lib/ui/confirmAction";
import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ChevronDown, KeyRound, Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { notify } from "@/lib/notifications/notify";
import { Notice } from "@/lib/ui";
import RetryButton from "@/app/(app)/(dashboard)/tasks/_components/RetryButton";
import { AddLibraryModelDialog, type AddModelStart, type ModelKind } from "@/app/models/AddLibraryModelDialog";
import { providerDisplayName } from "@/app/models/modelProviders";
import type { SuggestedModel } from "@/app/models/AddModelDialog";
import { ProviderAccountList } from "@/app/providers/ProviderAccounts";
import { accountsForVendor, accountsState, unclaimedModelAccounts, useProviders, type ProviderDescriptor } from "@/app/providers/useProviders";
import { Link } from "react-router-dom";
import { toolsApi, type CatalogModel, type ModelEndpoint } from "@/app/tools/api";
import { selectProviderAccessPath } from "@/app/tools/modelCatalogSelection";
import { accessLaneKind, accessLaneKindText, harnessName } from "@/app/tools/modelCatalogPresentation";
import { type BotDropTarget, BotModelDragProvider } from "@/app/tools/botModelDrag";
import { type MovableBot, useBotModelMove } from "@/app/tools/useBotModelMove";
import { type AccessLane, ModelRouteOptions, buildAccessLanes, laneInUse } from "./ProviderAccessLanes";
import { BotRouteMap } from "./BotRouteMap";
import { KindBand, KindPanel, MediaDefaultPanel, MediaLibraryPanel } from "./MediaModelPanels";
import { jobsLeftBehindNote, useJobModel } from "./jobModel";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { connectionRoutes, endpointName, oneOllamaRoute } from "@/app/models/endpointOptions";
import { ModelCatalogSheets } from "./ModelCatalogSheets";
import { ModelCatalogSystem } from "./ModelCatalogSystem";
import { ProviderGroup } from "./ProviderGroup";
import { useModelCatalog } from "./useModelCatalog";
import { useCatalogMutation } from "./useCatalogMutation";
import { useCatalogEditors } from "./useCatalogEditors";
import { useProviderExpansion } from "./useProviderExpansion";

const EMPTY_ACCOUNTS: ProviderDescriptor[] = [];
const HEADING = "text-caption font-medium uppercase tracking-[0.14em] text-white/35";
/** Chat across the top, then pictures and video side by side once both fit. */
const KINDS_GRID = "grid items-start gap-3.5 @[44rem]:grid-cols-2";

/** With `canManage` false the page is read-only: what runs where, the library and every warning, with nothing to change (TASK-4300). */
export default function ModelCatalogAdmin({ canManage = true }: { canManage?: boolean }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState<AddModelStart | null>(null);
  const [managing, setManaging] = useState<{ lane: AccessLane; row: AccessLane["rows"][number] } | null>(null);
  const { providers: accountConnections, loading: accountsLoading, error: accountsError, refresh: refreshAccounts } = useProviders();
  const accounts = accountConnections ?? EMPTY_ACCOUNTS;
  const { models, accessPaths, endpoints, bots, pending, loadError, retryLoad, friendlyAccess, providers, pulls, laneLabels } = useModelCatalog(accounts);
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
  const openAdd = (kind: ModelKind, provider?: string, accessKey?: string, model?: SuggestedModel) =>
    setAdding({ kind, provider, accessKey, accessLabel: accessKey ? laneLabels.get(accessKey) : undefined, model });
  /** An account may have been connected in the window, with or without adding a model. */
  const closeAdd = () => {
    setAdding(null);
    void refreshAccounts();
    void qc.invalidateQueries({ queryKey: ["model-catalog", "access-paths"] });
  };
  /** From a window that needs a provider's key: open that provider's accounts and go there. */
  const showAccounts = (vendor: string) => {
    if (!providers.some((provider) => provider.key === vendor)) return newAccess(vendor);
    expansion.openAccounts(vendor);
    // After the window has closed and handed its focus back.
    window.setTimeout(() => {
      const group = document.getElementById(`provider-${vendor}`);
      group?.querySelector("button")?.focus({ preventScroll: true });
      (group?.querySelector("details[open]") ?? group)?.scrollIntoView({ block: "center" });
    }, 50);
  };
  const showWhoRunsWhat = () => {
    const heading = document.getElementById("bot-map-heading");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "center" });
  };
  const chatModels = configuredProviders.reduce((total, provider) => total + provider.models.length, 0);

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
    const dropped = endpoints.find((route) => route.id === target.endpointId);
    const endpointIds = dropped ? connectionRoutes(dropped, endpoints).map((route) => route.id) : target.endpointId == null ? [] : [target.endpointId];
    if (bot.endpoint_id != null && endpointIds.includes(bot.endpoint_id)) {
      // Two "Who runs what" rows can differ only in the program the bots run in, which a drop doesn't change.
      const harness = harnessName(bot);
      if (target.harness && target.harness !== harness) notify.info(`${bot.name} already runs ${label}, through ${harness}. A drop doesn't switch it to ${target.harness}.`);
      return;
    }
    const note = target.endpointId == null ? undefined : billingNote(bot, target.endpointId);
    void move.dropOnModel(bot, target.modelKey, endpointIds, label, note);
  };

  const deleteCatalogModel = async (model: CatalogModel) => {
    const routes = endpoints.filter((endpoint) => endpoint.model_key === model.key);
    const routeIds = new Set(routes.map((endpoint) => endpoint.id));
    const assigned = bots.filter((bot) => bot.endpoint_id != null && routeIds.has(bot.endpoint_id));
    if (assigned.length) {
      notify.error(`${model.display_name || model.key} is used by ${assigned.map((bot) => bot.name).join(", ")}. Change those bots first.`);
      return;
    }
    const routeCount = oneOllamaRoute(routes).length;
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

  // Providers with one access pack side by side as far as the width allows, and a row that isn't
  // full stretches its cards to fill it; one with several accesses keeps a full row for its columns.
  const providerCards = (group: typeof providers) => (
    <div className="flex flex-wrap items-start gap-2">
      {group.map((provider) => {
        const isOpen = expansion.isOpen(provider);
        const lanes = buildAccessLanes(provider.accessPaths, provider.endpoints, provider.models, bots, laneLabels, pulls);
        const routed = new Set(provider.endpoints.map((endpoint) => endpoint.model_key));
        const providerAccounts = accountsForVendor(provider.key, accounts);
        return <div key={provider.key} id={`provider-${provider.key}`} className={clsx("min-w-0 grow", lanes.filter(laneInUse).length > 1 ? "basis-full" : "basis-[22rem]")}><ProviderGroup
          providerKey={provider.key}
          models={provider.models}
          unroutedModels={provider.models.filter((model) => !routed.has(model.key))}
          accessPaths={provider.accessPaths}
          lanes={lanes}
          botCount={lanes.reduce((total, lane) => total + lane.botCount, 0)}
          accounts={providerAccounts}
          accountsStatus={accountsState(providerAccounts)}
          onAccountsChanged={() => void refreshAccounts()}
          canManage={canManage}
          open={isOpen}
          accountsOpen={expansion.isRecovering(provider.key)}
          onToggle={() => expansion.toggleProvider(provider)}
          onAddSetup={(modelKey) => newEndpoint(provider.key, modelKey)}
          onAddModel={() => openAdd("chat", provider.key)}
          onAddToLane={(access) => openAdd("chat", access.vendor, access.key)}
          onAddDownloaded={(pull) => openAdd("chat", provider.key, pull.access, { id: pull.model, name: pull.name, contextLength: pull.context_length })}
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
  );

  return (
    <div className="space-y-4 pb-8">
      {pending ? (
        <div className="flex min-h-40 items-center justify-center gap-2 rounded-2xl border border-white/[0.08] bg-white/[0.025] text-body text-white/40">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading models…
        </div>
      ) : loadError ? (
        <Notice tone="error" size="sm" action={<RetryButton onRetry={retryLoad} label="Retry loading models" />}>Couldn&apos;t load models: {loadError.message}</Notice>
      ) : (<BotModelDragProvider bots={bots} onDrop={requestDrop} readOnly={!canManage}>
        <div className="grid gap-7">
        <section aria-labelledby="bot-map-heading" className="@container min-w-0">
          <div className="mb-2 px-1"><h2 id="bot-map-heading" tabIndex={-1} className={clsx(HEADING, "outline-none")}>Who runs what</h2><p className="mt-1 text-caption text-white/45">The model behind each bot, and the default for pictures and video.{canManage ? <> <span className="pointer-coarse:hidden">Drag a bot onto another row or a model below, or click it to pick one.</span><span className="hidden pointer-coarse:inline">Tap a bot to change its model, or hold and drag it onto another row or a model below.</span></> : null}</p></div>
          <div className={KINDS_GRID}>
            <KindPanel kind="chat" title="Chat" subtitle={`${bots.length} bot${bots.length === 1 ? "" : "s"} and background jobs`} className="@[44rem]:col-span-2">
              <BotRouteMap bots={bots} endpoints={endpoints} accessPaths={accessPaths} models={models} accounts={accountConnections ?? undefined} movingSlug={move.movingSlug} onMoveBot={move.openMoveMenu} jobs={jobs} onMoveJobs={canManage ? (endpoint) => void moveJobs(endpoint) : undefined} />
            </KindPanel>
            <MediaDefaultPanel kind="image" onAdd={canManage ? () => openAdd("image") : undefined} />
            <MediaDefaultPanel kind="video" onAdd={canManage ? () => openAdd("video") : undefined} />
          </div>
        </section>
        <section aria-labelledby="providers-heading" className="@container min-w-0">
          <div className="mb-2 px-1"><h2 id="providers-heading" className={HEADING}>Model library</h2><p className="mt-1 text-caption text-white/45">{canManage ? <>Every model you&apos;ve added, by what it makes.</> : "Every model added here, by what it makes."}{canManage ? <> <span className="pointer-coarse:hidden">Drag a bot onto a chat model to move it.</span><span className="hidden pointer-coarse:inline">Hold and drag a bot onto a chat model to move it.</span></> : null}</p></div>
          {accountsError ? <Notice tone="error" size="sm" className="mb-2" action={<RetryButton onRetry={() => void refreshAccounts()} retrying={accountsLoading} label="Retry loading provider accounts" />}>{accountConnections ? "Couldn't refresh provider accounts; showing the last loaded state" : "Couldn't load provider accounts, so none are shown"}: {accountsError}</Notice> : accountsLoading && !accountConnections ? <div className="mb-2 flex items-center gap-2 px-1 text-caption text-white/40"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading accounts…</div> : null}
          <div className={clsx(KINDS_GRID, "@[44rem]:gap-y-7")}>
            <div className="min-w-0 @[44rem]:col-span-2">
              <KindBand kind="chat" title="Chat models" titleId="chat-models-heading" large onAdd={canManage ? () => openAdd("chat") : undefined} className="rounded-xl border border-white/[0.14]"
                subtitle={`${chatModels} model${chatModels === 1 ? "" : "s"} from ${configuredProviders.length} provider${configuredProviders.length === 1 ? "" : "s"}`} />
              {configuredProviders.length ? <div className="mt-2">{providerCards(configuredProviders)}</div> : null}
            </div>
            <MediaLibraryPanel kind="image" onAdd={canManage ? () => openAdd("image") : undefined} />
            <MediaLibraryPanel kind="video" onAdd={canManage ? () => openAdd("video") : undefined} />
          </div>
          {canManage ? <>
          {setupProviders.length || otherAccounts.length ? <div className="mb-2 mt-7 px-1"><h2 className={HEADING}>Add or set up a provider</h2>{setupProviders.length ? <p className="mt-1 text-caption text-white/45">Providers with no models on an account yet.</p> : null}</div> : null}
          {setupProviders.length ? providerCards(setupProviders) : null}
          {otherAccounts.length ? <details className="group mt-2 rounded-xl border border-white/[0.08] bg-white/[0.025]">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 px-3 text-caption text-[var(--text-secondary)] [&::-webkit-details-marker]:hidden">
              <KeyRound className="h-4 w-4 text-[var(--text-muted)]" />
              <span className="flex-1 font-medium text-[var(--text-primary)]">Other model accounts</span>
              <ChevronDown className="h-4 w-4 transition group-open:rotate-180" />
            </summary>
            <div className="space-y-2 border-t border-[var(--border-default)] p-3 sm:p-4">
              <ProviderAccountList accounts={otherAccounts} onChanged={() => void refreshAccounts()} />
            </div>
          </details> : null}
          <p className="mt-3 px-1 text-caption text-white/35">Provider accounts sit under each provider. Release, GitHub and search accounts are under <Link to="/settings/integrations" className="underline decoration-white/20 underline-offset-2 hover:text-white/60">Settings → Integrations</Link>. <button type="button" onClick={() => newAccess()} className="underline decoration-white/20 underline-offset-2 hover:text-white/60">Add a provider</button></p>
          </> : null}
        </section>
        </div>
      </BotModelDragProvider>)}

      {canManage ? <ModelCatalogSystem editors={editors} models={models} accessPaths={accessPaths} endpoints={endpoints} friendlyAccess={friendlyAccess} mutation={mutation} onDeleteModel={(model) => void deleteCatalogModel(model)} /> : null}

      {move.pickerElement}
      {managing ? <ModelRouteOptions lane={managing.lane} row={managing.row} removing={mutation.isPending}
        onEditModel={() => { const { row } = managing; setManaging(null); editCombined(row.model, endpoints.filter((route) => route.model_key === row.model.key)); }}
        onRouteSettings={() => { const { row } = managing; setManaging(null); editEndpoint(row.route); }}
        onRemove={() => removeFromLane(managing)}
        onClose={() => setManaging(null)} /> : null}
      {adding ? <AddLibraryModelDialog start={adding} onClose={closeAdd} onChooseBots={showWhoRunsWhat} onSetUp={showAccounts} /> : null}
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
