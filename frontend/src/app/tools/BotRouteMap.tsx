import clsx from "clsx";
import { KeyRound } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import ProviderIcon from "@/app/models/ProviderIcon";
import { DROP_HIGHLIGHT, DroppableRouteRow, MovableBotChip } from "@/app/tools/botModelDrag";
import { connectionKey, endpointVendor, providerDisplayName } from "@/app/models/modelProviders";
import { JobModelChip } from "@/app/tools/JobModelChip";
import type { JobModel } from "@/app/tools/jobModel";
import type { CatalogModel, ModelAccessPath, ModelEndpoint } from "@/app/tools/api";
import { botRouteSummary, harnessName } from "@/app/tools/modelCatalogPresentation";
import type { MovableBot } from "@/app/tools/useBotModelMove";
import { accountLabel, type ProviderDescriptor } from "@/app/providers/useProviders";

const ROW = "grid grid-cols-1 gap-2 px-3 py-2.5 @[40rem]:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)] @[40rem]:items-center @[40rem]:gap-4";

interface MapGroup {
  key: string;
  model: string | null;
  provider: string | null;
  route: { label: string; metered: boolean };
  /** What a bot dropped on the row moves to; null when the row names no route. */
  target: { modelKey: string; endpointId: number; harness: string } | null;
  bots: MovableBot[];
}

function GroupRow({ group, children }: { group: MapGroup; children: ReactNode }) {
  const { target } = group;
  if (!target) return <li className={ROW}>{children}</li>;
  return <DroppableRouteRow as="li" scope={`route-map/${target.harness}`} {...target}
    className={(isOver) => clsx(ROW, "transition-colors", isOver && DROP_HIGHLIGHT)}>{children}</DroppableRouteRow>;
}

/** A model, its company and how it connects, with what is wrong with it. */
export function ModelAndRoute({ group, warning }: { group: Pick<MapGroup, "model" | "provider" | "route">; warning?: string | null }) {
  return <div className="min-w-0">
    <div className="flex min-w-0 items-center gap-1.5">
      {group.provider ? <ProviderIcon provider={group.provider} className="h-3.5 w-3.5 shrink-0 text-white/55" /> : null}
      {group.model ? <span className="truncate text-body font-medium text-white/85">{group.model}</span> : <span className="text-body text-amber-200/80">No model</span>}
      {group.provider ? <span className="shrink-0 text-caption text-white/35">{providerDisplayName(group.provider)}</span> : null}
    </div>
    <span className={clsx("mt-1 inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-caption", group.route.metered ? "border-amber-300/30 bg-amber-400/10 text-amber-100" : "border-white/10 bg-white/[0.04] text-white/65")}
      title={group.route.metered ? "Billed per call to an API key" : undefined}>
      {group.route.metered ? <KeyRound className="h-3 w-3 shrink-0" aria-hidden /> : null}
      <span className="min-w-0 break-words">{group.route.label}</span>
    </span>
    {warning ? <p className="mt-1 break-words text-caption text-amber-200/80">{warning}</p> : null}
  </div>;
}

/**
 * Who runs what (TASK-2594): one row per model + connection, with the bots on
 * it, so the whole fleet reads at a glance. The connection is in plain words
 * ("Codex subscription", "Claude Code · OpenRouter API key"). Tapping a bot
 * opens the same model picker as the library. Bots drag between these rows and
 * the library's models in any direction (render inside BotModelDragProvider).
 */
export function BotRouteMap({ bots, endpoints, accessPaths, models, accounts = [], movingSlug, onMoveBot, jobs, onMoveJobs }: {
  bots: MovableBot[];
  /** Provider connections, to name which Claude subscription a row uses (TASK-3103). */
  accounts?: readonly ProviderDescriptor[];
  endpoints: ModelEndpoint[];
  accessPaths: ModelAccessPath[];
  models: CatalogModel[];
  movingSlug: string | null;
  onMoveBot: (bot: MovableBot) => void;
  /** The model background jobs use, as the last row (TASK-3848); without `onMoveJobs` it can only be read. */
  jobs?: JobModel;
  onMoveJobs?: (endpoint: ModelEndpoint) => void;
}) {
  const groups = useMemo<MapGroup[]>(() => {
    const endpointById = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
    const modelByKey = new Map(models.map((model) => [model.key, model]));
    const billingByKey = new Map(accessPaths.map((path) => [path.key, path.billing_mode]));
    const byKey = new Map<string, MapGroup>();
    for (const bot of bots) {
      const endpoint = bot.endpoint_id == null ? undefined : endpointById.get(bot.endpoint_id);
      const route = botRouteSummary(bot, endpoint, endpoint ? billingByKey.get(endpoint.access_path_key) : undefined,
        endpoint ? accountLabel(endpoint.access_path_key, accounts) : undefined);
      const key = endpoint ? `${endpoint.model_key}@${connectionKey(endpoint.access_path_key)}:${route.label}` : "none";
      const group = byKey.get(key) ?? {
        key,
        model: endpoint ? modelByKey.get(endpoint.model_key)?.display_name || endpoint.display_name || endpoint.model_key : null,
        provider: endpoint ? endpointVendor(endpoint) : null,
        route: endpoint ? route : { label: "Not assigned", metered: false },
        target: endpoint ? { modelKey: endpoint.model_key, endpointId: endpoint.id, harness: harnessName(bot) } : null,
        bots: [],
      };
      group.bots.push(bot);
      byKey.set(key, group);
    }
    for (const group of byKey.values()) group.bots.sort((a, b) => a.name.localeCompare(b.name));
    return [...byKey.values()].sort((a, b) =>
      Number(Boolean(a.provider)) - Number(Boolean(b.provider))
      || providerDisplayName(a.provider ?? "").localeCompare(providerDisplayName(b.provider ?? ""))
      || (a.model ?? "").localeCompare(b.model ?? "", undefined, { numeric: true })
      || a.route.label.localeCompare(b.route.label));
  }, [bots, endpoints, accessPaths, models, accounts]);

  const canChangeJobs = !!onMoveJobs;
  const jobsRow = useMemo(() => {
    if (jobs?.state !== "ready") return null;
    const endpoint = jobs.endpoint;
    if (!endpoint) return {
      group: { model: jobs.ref || null, provider: null, route: { label: jobs.ref ? "Can't run" : "Not set", metered: false } },
      warning: jobs.ref ? `This model can't run background jobs or is no longer in your library. ${canChangeJobs ? "Pick another." : "An admin needs to pick another."}`
        : `Chat titles and summaries need a model. ${canChangeJobs ? "Pick one." : "An admin needs to pick one."}`,
    };
    const billing = accessPaths.find((path) => path.key === endpoint.access_path_key)?.billing_mode;
    const eligibility = endpoint.eligibility;
    return {
      group: {
        model: models.find((model) => model.key === endpoint.model_key)?.display_name || endpoint.display_name || endpoint.model_key,
        provider: endpointVendor(endpoint),
        route: botRouteSummary({ harness: "Background" }, endpoint, billing),
      },
      warning: eligibility?.eligible === false ? eligibility.reason ?? "This connection isn't working." : null,
    };
  }, [jobs, accessPaths, models, canChangeJobs]);

  if (!groups.length) return <p className="px-3 py-4 text-caption text-white/45">No bots yet.</p>;

  return <ul className="@container divide-y divide-white/[0.06]" aria-label="Bots by model and connection">
    {groups.map((group) => <GroupRow key={group.key} group={group}>
      <ModelAndRoute group={group} />
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 pointer-coarse:gap-2">
        {group.bots.map((bot) => <MovableBotChip key={bot.slug} scope="route-map" bot={bot} moving={movingSlug === bot.slug} onMove={onMoveBot} />)}
      </div>
    </GroupRow>)}
    {jobs ? <li className={ROW}>
      <div className="min-w-0">
        {jobsRow ? <ModelAndRoute group={jobsRow.group} warning={jobsRow.warning} />
          : <p role="status" className={clsx("text-body", jobs.state === "failed" ? "text-amber-200/80" : "text-white/45")}>
            {jobs.state === "failed" ? "Couldn't check which model background jobs use." : "Checking which model background jobs use…"}
          </p>}
        {jobs.stale ? <p role="status" className="mt-1 text-caption text-amber-200/80">Couldn&apos;t refresh this, so it may be out of date.</p> : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 pointer-coarse:gap-2">
        <JobModelChip jobs={jobs} onChange={onMoveJobs} />
        {jobs.state === "failed" || jobs.stale ? <button type="button" onClick={jobs.retry} disabled={jobs.checking}
          className="inline-flex touch-manipulation items-center rounded-full px-2.5 py-1 text-label font-medium text-cyan-200 hover:text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-progress disabled:opacity-60 pointer-coarse:min-h-11">
          {jobs.checking ? "Checking…" : "Retry"}
        </button> : null}
      </div>
    </li> : null}
  </ul>;
}
