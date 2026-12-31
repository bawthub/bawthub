import ComputerAccessPopup from "@/app/computerAccess/ComputerAccessPopup";
import ComputerAccessRow from "@/app/computerAccess/ComputerAccessRow";
import { useAwayAccess } from "@/app/(app)/(dashboard)/tools/settings/phone-app/useAwayAccess";
import { modelUse } from "@/app/start/installRows";
import { useJobModel } from "@/app/tools/jobModel";
import { Notice } from "@/lib/ui/Notice";
import { BotIdentityPreview } from "./BotIdentityPreview";
import { presetRowNote } from "./BotPresetsPanel";
import type { BotMode } from "./BotsStep";
import type { FirstBotDraft } from "./FirstBotPanel";
import { FirstJobStep } from "./FirstJobStep";
import type { FirstJobDraft } from "./firstJob";
import { keptCopy } from "./firstRun";
import { lineupNeedsAttention, presetModelLabel } from "./presetLineup";
import { RuntimeStatus } from "./RuntimeStatus";
import { signInSummary, voiceSummary } from "./SelectionPanels";
import type { InstallStatus } from "./useInstallStatus";
import type { SetupConnections } from "./useSetupConnections";
import type { TopicState } from "@/app/start/useTopicCheck";
import type { SetupLineup } from "./useSetupLineup";

/** Names the bot only where one can do it: BawtHub on Linux itself, as Settings › Phone app says. */
function TailscaleHelp({ name }: { name: string }) {
  const { view } = useAwayAccess();
  return view?.botSetup ? <>ask {name} to help you set up Tailscale</> : <>set up Tailscale</>;
}

/** Pick the first job, review the choices, and finish or retry a lineup that is being created. */
export function FinishStep({ botMode, contactName, newInstall, adminReady, connections, lineup, install, draft, firstJob, onFirstJob, topicCheck, finalizing, finalizeError, agentCreated, awayNext, onAwayNext, onEditBots, onRecheck, onOpenBot }: {
  botMode: BotMode;
  /** The bot the person will talk to. */
  contactName: string | null;
  newInstall: boolean;
  adminReady: boolean;
  connections: SetupConnections;
  lineup: SetupLineup;
  install: InstallStatus;
  draft: FirstBotDraft;
  firstJob: FirstJobDraft;
  onFirstJob: (next: FirstJobDraft) => void;
  topicCheck: TopicState;
  finalizing: boolean;
  finalizeError: string | null;
  agentCreated: boolean;
  /** Setup ends on Settings › Phone app › Away from home. */
  awayNext: boolean;
  onAwayNext: (next: boolean) => void;
  onEditBots: () => void;
  onRecheck: () => void;
  onOpenBot: (slug: string) => void;
}) {
  const { eligibleEndpoints, teamModels, modelIssue } = connections;
  const { posture, voice, runtime, runtimeReady } = install;
  const {
    lineupPending, lineupTarget, lineupApplying, coordinatorMissing, applyLineup, changeSelection,
    presets, presetEndpoints, presetError, presetResults, presetName, starter, plannedRows,
  } = lineup;
  const contactEndpoint = botMode === "custom" ? draft.endpointId
    : starter && (presetEndpoints[starter.ref] ?? presets?.plan.find((row) => row.ref === starter.ref)?.endpoint_id);
  const contactRoute = eligibleEndpoints.find((endpoint) => endpoint.id === contactEndpoint);
  const toCreate = plannedRows.filter((row) => row.action === "create");
  const existing = plannedRows.filter((row) => row.action === "skip");
  const stuck = plannedRows.filter((row) => row.action === "blocked" || row.action === "failed");
  const jobs = useJobModel();
  const { connection } = connections;
  // "Off" only when that's certain: the read worked and the server found no model for these jobs.
  // A local model takes them on once a bot uses it, so an empty setting isn't "Off" there.
  const jobsOff = jobs.state === "ready" && !jobs.stale && !jobs.checking
    && !!connection && !connection.small_jobs && connection.billing !== "local";
  const jobsModel = jobs.endpoint?.display_name ?? (jobsOff ? "Off" : null);
  const modelOf = (row: (typeof toCreate)[number]) => presetModelLabel({ ...row, endpoint_id: presetEndpoints[row.ref] ?? row.endpoint_id }, teamModels);
  const createdModels = new Set(toCreate.map(modelOf));
  /** Named only when every new bot runs on it. */
  const sharedModel = createdModels.size === 1 ? [...createdModels][0] : null;
  const contactModel = teamModels.find((model) => model.id === contactEndpoint)?.label ?? null;
  return (
    <div className="space-y-6">
      {lineupPending && <h3 className="text-title font-semibold text-white/85">Finish the lineup</h3>}
      <RuntimeStatus runtime={runtime} lineup={botMode === "presets"} />
      {newInstall && !lineupPending && !agentCreated && (
        <FirstJobStep value={firstJob} onChange={onFirstJob} check={topicCheck} disabled={finalizing}
          use={contactRoute ? modelUse(contactRoute) : null} />
      )}
      {botMode === "custom" && !newInstall && <BotIdentityPreview draft={draft} />}
      {botMode === "presets" && !lineupPending && stuck.length > 0 && (
        <Notice tone="warning" action={
          <button type="button" disabled={finalizing} onClick={onEditBots} className="min-h-11 rounded-lg border border-white/20 px-3 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">Change bots</button>
        }>
          {stuck.map((row) => <p key={row.ref}>{[`${presetName(row)} won’t be created.`, presetRowNote(row)].filter(Boolean).join(" ")}</p>)}
        </Notice>
      )}
      {botMode === "presets" && !lineupPending && existing.length > 0 && (
        <ul className="space-y-2 text-body text-white/80">
          {existing.map((row) => <li key={row.ref}>{presetName(row)}: {presetRowNote(row) ?? "already exists"}</li>)}
        </ul>
      )}
      <dl className="flex flex-wrap gap-x-6 gap-y-1 rounded-lg border border-white/10 bg-white/[0.025] p-3 text-body">
        {contactName && !lineupPending && (botMode === "custom" || plannedRows.length === 1) && (<>
          <div className="flex gap-2"><dt className="text-white/45">Bot:</dt> <dd className="font-medium text-white/80">{contactName}{botMode === "presets" || presets?.coordinator_required ? ", your coordinator" : ""}</dd></div>
          <div className="flex gap-2"><dt className="text-white/45">Model:</dt> <dd className="font-medium text-white/80">{contactModel ?? "Checking…"}</dd></div>
        </>)}
        {botMode === "presets" && !lineupPending && plannedRows.length > 1 && toCreate.length > 0 && (<>
          <div className="flex gap-2"><dt className="text-white/45">Bots:</dt> <dd className="font-medium text-white/80">{toCreate.map(presetName).join(", ")}</dd></div>
          {sharedModel && <div className="flex gap-2"><dt className="text-white/45">Model:</dt> <dd className="font-medium text-white/80">{sharedModel}</dd></div>}
        </>)}
        {jobsModel && <div className="flex gap-2"><dt className="text-white/45">Background jobs:</dt> <dd className="font-medium text-white/80">{jobsModel}</dd></div>}
        <div className="flex gap-2"><dt className="text-white/45">Sign-in:</dt> <dd className="font-medium text-white/80">{signInSummary(posture)}</dd></div>
        <div className="flex gap-2"><dt className="text-white/45">Voice:</dt> <dd className="font-medium text-white/80">{voiceSummary(voice)}</dd></div>
      </dl>
      <section aria-label="Away from home" className="space-y-1 rounded-lg border border-white/10 bg-white/[0.025] p-3 text-body leading-6 text-white/75">
        <h3 className="font-semibold text-white/90">Away from home</h3>
        <p>We recommend a home VPN. After setup, check the one you have or {adminReady ? <TailscaleHelp name={contactName ?? "your bot"} /> : "set up Tailscale"}.</p>
        <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2.5 text-white/85">
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-cyan-300" checked={awayNext} disabled={finalizing || lineupApplying} onChange={(event) => onAwayNext(event.target.checked)} />
          Open Settings › Phone app when I finish
        </label>
      </section>
      {/* Setup is outside the app layout, so it brings the popup itself. */}
      {adminReady && <><ComputerAccessRow canTurnOff /><ComputerAccessPopup /></>}
      {agentCreated && <p className="text-body text-emerald-100">Your custom bot was created.</p>}
      {lineupPending && (
        <div className="space-y-3 rounded-lg border border-white/10 bg-white/[0.025] px-4 py-3 text-body leading-6 text-white/75">
          {!presetResults && !presetError && <p>{lineupApplying ? "Creating your selected bots…" : "A saved selection is ready to retry."}</p>}
          {presetResults?.map((row) => (
            <p key={row.ref}>{presetName(row)}: {row.action === "created" ? "created" : row.reason ?? "not created"}</p>
          ))}
          {presetError && <p role="alert" className="text-red-100/85">{presetError}</p>}
          {coordinatorMissing && <p role="alert" className="text-amber-100/85">Your coordinator couldn’t be created, so no other bot was either. It’s the bot you start with, and setup opens it as soon as a retry works.</p>}
          {presetResults && lineupNeedsAttention(presetResults) && <p>Fix the reported issues, then retry. Existing bots won’t be changed.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={lineupApplying || !runtimeReady || !adminReady} onClick={() => void applyLineup()}
              className="min-h-11 rounded-lg border border-cyan-300/30 px-4 text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
              {lineupApplying ? "Creating…" : "Retry selected bots"}
            </button>
            {lineupTarget && <button type="button" disabled={lineupApplying || !adminReady} onClick={() => onOpenBot(lineupTarget)}
              className="min-h-11 rounded-lg border border-white/20 px-4 text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
              Open BawtHub
            </button>}
            <button type="button" disabled={lineupApplying} onClick={() => { changeSelection(); onEditBots(); }}
              className="min-h-11 rounded-lg border border-white/20 px-4 text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
              Change selection
            </button>
          </div>
        </div>
      )}
      {((botMode === "custom" && modelIssue) || finalizeError) && <div className="flex flex-wrap gap-2">
        <button type="button" disabled={finalizing} onClick={onEditBots} className="min-h-11 rounded-lg border border-white/20 px-4 text-body text-cyan-100 disabled:opacity-40">Review model and connection</button>
        <button type="button" onClick={onRecheck} className="min-h-11 rounded-lg border border-white/20 px-4 text-body text-cyan-100">Check again</button>
        <p className="w-full text-body text-white/65">{keptCopy(botMode === "presets")}</p>
      </div>}
      {finalizeError && <Notice tone="error">{finalizeError}</Notice>}
    </div>
  );
}
