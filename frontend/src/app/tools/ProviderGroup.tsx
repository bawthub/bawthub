import clsx from "clsx";
import { ChevronDown, KeyRound, Pencil, Plus, Settings2, Trash2 } from "lucide-react";
import { providerDisplayName } from "@/app/models/modelProviders";
import { type OllamaPull } from "@/app/models/ollamaPullsLive";
import ProviderIcon from "@/app/models/ProviderIcon";
import { ProviderAccountCard } from "@/app/providers/ProviderConnections";
import { type AccountsState, type ProviderDescriptor } from "@/app/providers/useProviders";
import { type CatalogModel, type ModelAccessPath, type ModelEndpoint } from "@/app/tools/api";
import { type MovableBot } from "@/app/tools/useBotModelMove";
import { type AccessLane, ProviderAccessLanes, UnusedAccessShortcuts, laneInUse } from "./ProviderAccessLanes";

/** One status for a provider header: account trouble outranks catalog state. */
function providerStatus(empty: boolean, configured: boolean, accounts: AccountsState): { label: string; dot: string; tone: string; alert: boolean; showLabel?: boolean } {
  if (accounts === "broken") return { label: "Account needs attention", dot: "bg-red-400", tone: "text-red-300/85", alert: true };
  if (accounts === "warning") return { label: "Account expiring", dot: "bg-amber-400", tone: "text-amber-300/85", alert: true };
  if (accounts === "offline") return { label: "Offline", dot: "bg-white/25", tone: "text-white/45", alert: false, showLabel: true };
  if (empty) return accounts === "connected"
    ? { label: "Account connected, no models", dot: "bg-white/30", tone: "", alert: false }
    : { label: "No models", dot: "bg-white/20", tone: "", alert: false };
  if (!configured) return { label: "Not configured", dot: "bg-amber-300", tone: "text-amber-300/85", alert: true };
  return { label: "Configured", dot: "bg-emerald-400", tone: "", alert: false };
}

/**
 * One provider: its accesses as lanes (API key, each subscription account,
 * local engine) holding the models added to them, then shortcuts for accesses
 * with nothing on them yet, catalog models not on any account, and the
 * provider's account upkeep (TASK-3709).
 */
export function ProviderGroup({ providerKey, models, unroutedModels, accessPaths, lanes, botCount, accounts, accountsStatus, onAccountsChanged, canManage, open, accountsOpen, onToggle, onAddSetup, onAddModel, onAddToLane, onAddDownloaded, onManage, onEditModel, onDeleteModel, onProviderSettings, movingSlug, onMoveBot }: { providerKey: string; models: CatalogModel[]; unroutedModels: CatalogModel[]; accessPaths: ModelAccessPath[]; lanes: AccessLane[]; botCount: number; accounts: ProviderDescriptor[]; accountsStatus: AccountsState; onAccountsChanged: () => void; canManage: boolean; open: boolean; accountsOpen: boolean; onToggle: () => void; onAddSetup: (modelKey: string) => void; onAddModel: () => void; onAddToLane: (access: ModelAccessPath) => void; onAddDownloaded: (pull: OllamaPull) => void; onManage: (lane: AccessLane, row: AccessLane["rows"][number]) => void; onEditModel: (model: CatalogModel, routes: ModelEndpoint[]) => void; onDeleteModel: (model: CatalogModel) => void; onProviderSettings: () => void; movingSlug: string | null; onMoveBot: (bot: MovableBot) => void }) {
  const usedLanes = lanes.filter(laneInUse);
  const emptyLanes = lanes.filter((lane) => !laneInUse(lane));
  const empty = usedLanes.length === 0;
  const pullCount = (state: OllamaPull["state"]) => lanes.reduce((total, lane) => total + lane.pulls.filter((pull) => pull.state === state).length, 0);
  const modelCount = new Set(usedLanes.flatMap((lane) => lane.rows.map((row) => row.model.key))).size;
  const status = providerStatus(models.length === 0, accessPaths.length > 0, accountsStatus);
  const summary = [
    `${modelCount} ${modelCount === 1 ? "model" : "models"}`,
    `${botCount} ${botCount === 1 ? "bot" : "bots"}`,
    unroutedModels.length ? `${unroutedModels.length} not on an account` : null,
    pullCount("running") ? `${pullCount("running")} downloading` : null,
    pullCount("done") ? `${pullCount("done")} downloaded` : null,
    pullCount("failed") ? `${pullCount("failed")} failed to download` : null,
  ].filter(Boolean).join(" · ");
  return <article className={clsx("@container overflow-hidden rounded-xl border transition", empty ? "bg-transparent" : "bg-white/[0.025]", open ? "border-white/[0.14]" : empty ? "border-white/[0.06]" : "border-white/[0.08]")}>
    <button type="button" onClick={onToggle} aria-expanded={open} className={clsx("flex min-h-14 w-full items-center gap-2.5 px-3 text-left", empty ? "hover:bg-white/[0.025]" : "bg-black/40 hover:bg-black/30")}>
      <span className={clsx("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border", empty ? "border-transparent text-white/45" : "border-white/10 bg-black/20 text-white/80")}><ProviderIcon provider={providerKey} className="h-4.5 w-4.5" /></span>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className={clsx("shrink-0", empty ? "text-body font-medium text-white/60" : "text-subtitle font-semibold text-white")}>{providerDisplayName(providerKey)}</span>
        <span className="truncate text-caption tabular-nums text-white/45">{summary}</span>
        {status.alert || status.showLabel ? <span className={clsx("ml-auto shrink-0 text-caption", status.tone)}>{status.label}</span> : null}
        <span className={clsx("h-1.5 w-1.5 shrink-0 rounded-full", !(status.alert || status.showLabel) && "ml-auto", status.dot)} title={status.label} aria-label={status.label} />
      </span>
      <ChevronDown className={clsx("h-4 w-4 shrink-0 text-white/30 transition-transform", open && "rotate-180")} />
    </button>
    {open ? <div className="border-t border-white/[0.1]">
      {canManage ? <div className="flex min-h-10 items-center justify-end gap-1.5 border-b border-white/[0.06] px-2">
        <button type="button" onClick={onProviderSettings} className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-caption text-white/50 hover:bg-white/[0.06] hover:text-white"><Settings2 className="h-3 w-3" /> Provider setup</button>
        <button type="button" onClick={onAddModel} className="inline-flex min-h-8 items-center gap-1 rounded-md bg-cyan-400/10 px-2 text-caption text-cyan-100 hover:bg-cyan-400/20"><Plus className="h-3 w-3" /> Add model</button>
      </div> : null}
      {usedLanes.length ? <ProviderAccessLanes canManage={canManage} lanes={usedLanes} movingSlug={movingSlug} onMoveBot={onMoveBot} onAddToLane={onAddToLane} onAddDownloaded={onAddDownloaded} onManage={onManage} /> : null}
      {canManage ? <UnusedAccessShortcuts lanes={emptyLanes} onAddToLane={onAddToLane} /> : null}
      {unroutedModels.length ? <div className="border-t border-white/[0.06]">
        <p className="px-3 pt-2.5 text-caption font-medium uppercase tracking-[0.14em] text-white/35">Not on an account yet</p>
        <div className="divide-y divide-white/[0.06]">{unroutedModels.map((model) => {
          const name = model.display_name || model.key;
          return <div key={model.id} title={model.description || undefined} className="flex min-h-12 items-center gap-2 px-3 py-1.5">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300/75" title="Needs setup" />
            <h3 className="min-w-0 flex-1 truncate text-body font-medium text-white/75">{name}</h3>
            {canManage ? <>
            <button type="button" title="Edit model" aria-label={`Edit ${name}`} onClick={() => onEditModel(model, [])} className="inline-flex h-9 w-9 items-center justify-center rounded-md text-white/45 hover:bg-white/[0.07] hover:text-white md:w-auto md:gap-1 md:px-2"><Pencil className="h-3 w-3" /><span className="hidden text-caption md:inline">Edit</span></button>
            <button type="button" title="Put it on an account" aria-label={`Set up ${name}`} onClick={() => onAddSetup(model.key)} className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-cyan-400/10 text-cyan-100 md:w-auto md:gap-1 md:px-2"><Plus className="h-3 w-3" /><span className="hidden text-caption md:inline">Set up</span></button>
            <button type="button" title={`Delete ${name}`} aria-label={`Delete ${name}`} onClick={() => onDeleteModel(model)} className="inline-flex h-9 w-9 items-center justify-center rounded-md text-red-300/50 hover:bg-red-500/10 hover:text-red-200 md:w-auto md:gap-1 md:px-2"><Trash2 className="h-3 w-3" /><span className="hidden text-caption md:inline">Delete</span></button>
            </> : null}
          </div>;
        })}</div>
      </div> : null}
      {canManage && accounts.length ? <ProviderAccountsDisclosure accounts={accounts} status={accountsStatus} forceOpen={accountsOpen} onChanged={onAccountsChanged} /> : null}
    </div> : null}
  </article>;
}

/** Account upkeep (reconnect, balance, renewal) stays one tap away under the
 *  models, collapsed unless an account needs attention (TASK-2594). */
function ProviderAccountsDisclosure({ accounts, status, forceOpen, onChanged }: { accounts: ProviderDescriptor[]; status: AccountsState; forceOpen: boolean; onChanged: () => void }) {
  const alert = status === "broken" || status === "warning";
  // A pending browser sign-in reopens its provider after a reload; open the
  // accounts too so the recovered form isn't hidden.
  return <details open={alert || forceOpen || undefined} className="group border-t border-white/[0.06]">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-caption text-white/50 hover:text-white/75 [&::-webkit-details-marker]:hidden">
      <KeyRound className="h-3.5 w-3.5 shrink-0" />
      <span className="flex-1">{accounts.length === 1 ? "Account" : `Accounts (${accounts.length})`}{alert ? <span className={clsx("ml-2", status === "broken" ? "text-red-300/85" : "text-amber-300/85")}>{status === "broken" ? "needs attention" : "expiring"}</span> : null}</span>
      <ChevronDown className="h-4 w-4 transition group-open:rotate-180" />
    </summary>
    <div className="space-y-2 px-3 pb-3">{accounts.map((d) => <ProviderAccountCard key={d.id} descriptor={d} onChanged={onChanged} />)}</div>
  </details>;
}
