"use client";

import clsx from "clsx";
import { Cpu, Ellipsis, KeyRound, Pencil, Plus, Settings2, Trash2, UserRound, X } from "lucide-react";

import { PopupShell } from "@/lib/ui";
import { isRouteEligible, oneRoutePerServer } from "@/app/models/addModelRoutes";
import { connectionRoutes } from "@/app/models/endpointOptions";
import { endpointVendor, isSameConnection, providerDisplayName } from "@/app/models/modelProviders";
import { OllamaPullRow } from "@/app/models/OllamaPullRow";
import { sameOllamaModel } from "@/app/models/ollamaPull";
import type { OllamaPull } from "@/app/models/ollamaPullsLive";
import type { BotProfileResponse, CatalogModel, ModelAccessPath, ModelEndpoint } from "@/app/tools/api";
import { DROP_HIGHLIGHT, DroppableRouteRow, MovableBotChip } from "@/app/tools/botModelDrag";
import { accessLaneKind, accessLaneKindText, accessLaneLabel } from "@/app/tools/modelCatalogPresentation";
import type { MovableBot } from "@/app/tools/useBotModelMove";

type Bots = BotProfileResponse["profiles"];

export interface AccessLane {
  access: ModelAccessPath;
  label: string;
  kindText: string;
  /** False when no route of this connection can be used yet. */
  ready: boolean;
  /** `route` is the one the row edits and removes; the backend keeps its twin in step. */
  rows: Array<{ route: ModelEndpoint; model: CatalogModel; bots: Bots }>;
  botCount: number;
  /** Downloads onto this access's Ollama server that still need showing. */
  pulls: OllamaPull[];
}

/** An access with models or a download gets a lane; the rest are shortcuts. */
export const laneInUse = (lane: AccessLane) => lane.rows.length > 0 || lane.pulls.length > 0;

/** Lane headings for every access, unique within its provider (TASK-3709). */
export function accessLaneLabels(accessPaths: readonly ModelAccessPath[], accountLabelOf: (key: string) => string | undefined): Map<string, string> {
  const labels = new Map<string, string>();
  for (const access of accessPaths) {
    const siblings = accessPaths.filter((item) => item.vendor === access.vendor);
    labels.set(access.key, accessLaneLabel(access, siblings, accountLabelOf));
  }
  return labels;
}

/** One lane per connection of a provider, each holding the models added to it once, with the bots on any of its routes. */
export function buildAccessLanes(
  accessPaths: readonly ModelAccessPath[],
  endpoints: readonly ModelEndpoint[],
  models: readonly CatalogModel[],
  bots: Bots,
  labels: ReadonlyMap<string, string>,
  pulls: readonly OllamaPull[] = [],
): AccessLane[] {
  const modelByKey = new Map(models.map((model) => [model.key, model]));
  return oneRoutePerServer(accessPaths)
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }))
    .map((access) => {
      const rows = endpoints
        .filter((route) => isSameConnection(route.access_path_key, access.key) && modelByKey.has(route.model_key))
        .map((route) => ({ route, routes: connectionRoutes(route, endpoints) }))
        .filter(({ route, routes }) => route.id === routes[0].id)
        .map(({ route, routes }) => ({ route, model: modelByKey.get(route.model_key)!,
          bots: bots.filter((bot) => routes.some((item) => item.id === bot.endpoint_id)) }))
        .sort((a, b) => (a.model.display_name || a.model.key).localeCompare(b.model.display_name || b.model.key, undefined, { numeric: true, sensitivity: "base" }));
      return {
        access,
        label: labels.get(access.key) ?? access.key,
        kindText: accessLaneKindText(access, rows.map((row) => row.route)),
        ready: accessPaths.some((path) => isSameConnection(path.key, access.key) && isRouteEligible(path)),
        rows,
        // A finished download whose model is already added has nothing left to say.
        pulls: pulls.filter((pull) => isSameConnection(pull.access, access.key)
          && !(pull.state === "done" && rows.some(({ route }) => sameOllamaModel(route.upstream_model_id || route.model_key, pull.model)))),
        botCount: rows.reduce((total, row) => total + row.bots.length, 0),
      };
    });
}

function LaneIcon({ access }: { access: ModelAccessPath }) {
  const kind = accessLaneKind(access);
  const Icon = kind === "local" ? Cpu : kind === "subscription" ? UserRound : KeyRound;
  return <Icon aria-hidden className="h-4 w-4 shrink-0 self-start mt-0.5 text-white/55" />;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * A configured provider's accesses side by side (stacked when the card is
 * narrow), each listing the models added to it with the bots running there.
 * Every model row is one route: a bot dropped on it runs that model on that
 * exact account.
 */
export function ProviderAccessLanes({ canManage, lanes, movingSlug, onMoveBot, onAddToLane, onAddDownloaded, onManage }: {
  canManage: boolean;
  lanes: AccessLane[];
  movingSlug: string | null;
  onMoveBot: (bot: MovableBot) => void;
  onAddToLane: (access: ModelAccessPath) => void;
  onAddDownloaded: (pull: OllamaPull) => void;
  onManage: (lane: AccessLane, row: AccessLane["rows"][number]) => void;
}) {
  return <div className="grid gap-2.5 p-2.5 @[59rem]:auto-cols-fr @[59rem]:grid-flow-col @[59rem]:items-start">
    {lanes.map((lane) => <section key={lane.access.key} aria-label={`${lane.label} models`} className="min-w-0 overflow-hidden rounded-lg border border-white/[0.09] bg-white/[0.015]">
      <header className="flex min-h-12 items-center gap-2 border-b border-white/[0.08] bg-white/[0.03] py-1.5 pl-3 pr-1">
        <LaneIcon access={lane.access} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-body font-semibold text-white/90" title={lane.access.key}>{lane.label}</h3>
          <p className="truncate text-caption text-white/45">
            {lane.kindText === lane.label ? null : <>{lane.kindText} · </>}{plural(lane.botCount, "bot")}
            {!lane.ready ? <span className="text-amber-300/85"> · not ready</span> : null}
          </p>
        </div>
        {canManage ? <button type="button" onClick={() => onAddToLane(lane.access)} aria-label={`Add model to ${lane.label}`} className="inline-flex min-h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-caption font-medium text-cyan-200 hover:bg-cyan-400/10">
          <Plus className="h-3.5 w-3.5" /> Add model
        </button> : null}
      </header>
      {lane.pulls.length ? <div className={clsx("divide-y divide-white/[0.06]", lane.rows.length > 0 && "border-b border-white/[0.06]")}>
        {lane.pulls.map((pull) => <OllamaPullRow key={pull.id} pull={pull} readOnly={!canManage} onAdd={() => onAddDownloaded(pull)} className="pl-3 pr-1" />)}
      </div> : null}
      {lane.rows.length ? <div className="divide-y divide-white/[0.06]">{lane.rows.map((row) => {
        const name = row.model.display_name || row.model.key;
        // Where the lane's text names both of Ollama's kinds, each row says its own.
        const rowKind = accessLaneKindText(lane.access, [row.route]);
        const mixed = rowKind !== lane.kindText;
        return <DroppableRouteRow key={row.route.id} modelKey={row.model.key} endpointId={row.route.id}
          title={canManage ? `${name}: drop a bot here to run it on ${lane.label}${mixed ? ` (${rowKind})` : ""}` : undefined}
          className={(isOver) => clsx("min-w-0 pl-3 pr-1 transition-colors", isOver ? DROP_HIGHLIGHT : "hover:bg-white/[0.02]")}>
          <div className="flex min-h-11 items-center gap-1">
            <h4 className="min-w-0 flex-1 truncate text-body font-medium text-white/85" title={row.model.description || row.model.key}>{name}</h4>
            {mixed ? <span className="shrink-0 whitespace-nowrap pl-1 pr-1 text-caption text-white/60">{rowKind}</span> : null}
            {canManage ? <button type="button" onClick={() => onManage(lane, row)} aria-label={`Manage ${name} on ${lane.label}`} title="Model options" className="grid h-10 w-10 shrink-0 place-items-center rounded-md text-white/45 hover:bg-white/[0.07] hover:text-white">
              <Ellipsis className="h-4.5 w-4.5" />
            </button> : null}
          </div>
          {row.bots.length ? <div className="-mt-1 flex flex-wrap gap-1.5 pb-2 pr-2 pointer-coarse:gap-2">
            {row.bots.map((bot) => <MovableBotChip key={bot.slug} bot={bot} moving={movingSlug === bot.slug} onMove={onMoveBot} />)}
          </div> : null}
        </DroppableRouteRow>;
      })}</div> : lane.pulls.length ? null : <p className="px-3 py-3.5 text-caption text-white/40">No models added</p>}
    </section>)}
  </div>;
}

/** Accesses with nothing on them yet: one quick add each, so empty lanes don't crowd the page. */
export function UnusedAccessShortcuts({ lanes, onAddToLane }: { lanes: AccessLane[]; onAddToLane: (access: ModelAccessPath) => void }) {
  if (!lanes.length) return null;
  return <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] px-3 py-2">
    <span className="text-caption text-white/40">Add a model to</span>
    {lanes.map((lane) => <button key={lane.access.key} type="button" onClick={() => onAddToLane(lane.access)} aria-label={`Add model to ${lane.label}`} title={`${lane.kindText} · ${lane.access.key}`}
      className="inline-flex min-h-9 items-center gap-1 rounded-md border border-white/10 px-2 text-caption text-white/65 hover:border-cyan-300/30 hover:text-cyan-100">
      <Plus className="h-3 w-3" /> {lane.label}
    </button>)}
  </div>;
}

/** The small window for one model's options. */
export function DialogFrame({ title, subtitle, onClose, busy, children }: { title: string; subtitle?: string; onClose: () => void; busy?: boolean; children: React.ReactNode }) {
  return <PopupShell label={title} onClose={onClose} closeDisabled={busy} overlayClassName="bg-black/60 backdrop-blur-sm" panelClassName="!bg-slate-950/95">
    <div className="flex items-start gap-3 border-b border-white/10 py-2 pl-5 pr-2">
      <div className="min-w-0 flex-1 py-1.5"><h2 className="break-words text-body font-semibold text-white">{title}</h2>{subtitle ? <p className="mt-0.5 text-caption text-white/50">{subtitle}</p> : null}</div>
      <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-white/50 hover:bg-white/10 hover:text-white disabled:opacity-30"><X className="h-4 w-4" /></button>
    </div>
    <div className="space-y-3 overflow-y-auto px-5 py-4 text-body text-[var(--text-secondary)]">{children}</div>
  </PopupShell>;
}

/** One model on one account: edit it, tune this route, or take it off this account only. */
export function ModelRouteOptions({ lane, row, removing, onEditModel, onRouteSettings, onRemove, onClose }: {
  lane: AccessLane;
  row: AccessLane["rows"][number];
  removing: boolean;
  onEditModel: () => void;
  onRouteSettings: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const name = row.model.display_name || row.model.key;
  const inUse = row.bots.length;
  const action = "inline-flex min-h-11 w-full items-center gap-2.5 rounded-lg border border-white/10 px-3 text-left text-body text-white/80 hover:bg-white/[0.06]";
  // This model's own kind: the lane's text can name both of Ollama's.
  const subtitle = new Set([providerDisplayName(endpointVendor(row.route)), lane.label, accessLaneKindText(lane.access, [row.route])]);
  return <DialogFrame title={name} subtitle={[...subtitle].join(" · ")} onClose={onClose} busy={removing}>
    <div className="grid gap-2">
      <button type="button" className={action} onClick={onEditModel} aria-label={`Edit ${name}`}><Pencil className="h-4 w-4 text-white/50" /> Edit model</button>
      <button type="button" className={action} onClick={onRouteSettings}><Settings2 className="h-4 w-4 text-white/50" /> Settings on {lane.label}</button>
    </div>
    <div className="border-t border-white/[0.08] pt-3">
      <p className="text-caption leading-relaxed text-white/55">{inUse
        ? `Move ${inUse === 1 ? "this bot" : `these ${inUse} bots`} (${row.bots.map((bot) => bot.name).join(", ")}) before removing the model.`
        : `Remove ${name} from ${lane.label} only? Other accounts and the model itself won't change.`}</p>
      <button type="button" disabled={inUse > 0 || removing} onClick={onRemove} aria-label={`Remove ${lane.label} route for ${name}`}
        className="mt-2.5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-red-400/30 bg-red-500/10 px-3 text-body text-red-100 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40">
        <Trash2 className="h-4 w-4" /> {removing ? "Removing…" : `Remove from ${lane.label}`}
      </button>
    </div>
  </DialogFrame>;
}
