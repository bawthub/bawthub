import { type Dispatch, type SetStateAction } from "react";
import { type AgentRuntime } from "./api";
import { FirstBotPanel, type FirstBotDraft } from "./FirstBotPanel";
import { RuntimeStatus } from "./RuntimeStatus";
import { BotPresetsPanel } from "./BotPresetsPanel";
import { PresetModelPrompt } from "./PresetModelPrompt";
import { PurposePicker, TeamPanel } from "./TeamPanel";
import { lineupNeedsAttention } from "./presetLineup";
import { Notice } from "@/lib/ui/Notice";
import type { SetupConnections } from "./useSetupConnections";
import type { SetupLineup } from "./useSetupLineup";

export type BotMode = "presets" | "custom";

/** Pick the starter team or fill in a custom bot. */
export function BotsStep({ botMode, onBotMode, newInstall, locked, finalizing, connections, lineup, draft, setDraft, runtime, onFixConnection, onRecheck }: {
  botMode: BotMode;
  onBotMode: (mode: BotMode) => void;
  newInstall: boolean;
  /** Creation has started, so how to create bots can't change. */
  locked: boolean;
  finalizing: boolean;
  connections: SetupConnections;
  lineup: SetupLineup;
  draft: FirstBotDraft;
  setDraft: Dispatch<SetStateAction<FirstBotDraft>>;
  runtime: AgentRuntime | null;
  onFixConnection: () => void;
  onRecheck: () => void;
}) {
  const { seeded, seedError, endpoints, teamModels, modelIssue } = connections;
  const {
    lineupPending, presets, presetSelection, presetIdentities, presetEndpoints, presetError,
    togglePreset, editPresetIdentity, chooseEndpoint, recheckLineup,
    purpose, choosePurpose, teamSize, chooseTeamSize, modelPromptOpen, setModelPromptOpen, starter, starterName, plannedRows,
  } = lineup;
  const companion = botMode === "presets" && purpose === "companion";
  return (
    <div className="space-y-6">
      {runtime && !companion && <RuntimeStatus runtime={runtime} lineup={botMode === "presets"} />}
      <div className="flex flex-wrap gap-2" role="group" aria-label="How to create bots">
        {([ ["presets", "Choose presets"], ["custom", "Create a custom bot"] ] as const).map(([mode, label]) => (
          <button key={mode} type="button" aria-pressed={botMode === mode} disabled={locked}
            onClick={() => onBotMode(mode)}
            className={`min-h-11 rounded-lg border px-4 text-body focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50 ${botMode === mode ? "border-cyan-300/40 bg-cyan-300/10 text-white" : "border-white/20 text-white/75"}`}>
            {label}
          </button>
        ))}
      </div>
      {seeded ? botMode === "custom" && (
        <FirstBotPanel draft={draft} onChange={setDraft} connectionIssue={modelIssue}
          becomesCoordinator={presets?.coordinator_required}
          onFixConnection={onFixConnection}
          onRecheck={onRecheck} />
      ) : seedError
        ? <Notice tone="error">{seedError}</Notice>
        : <p role="status" className="text-body leading-6 text-white/60">Preparing the model library…</p>}
      {seeded && botMode === "presets" && (
        <>
          {endpoints.isSuccess && !lineupPending && (!endpoints.data.some((endpoint) => endpoint.eligibility?.eligible !== false)
            // Only a model added for background jobs: it is never the team's default (TASK-3524).
            || presets?.plan.some((row) => row.code === "no_chat_model" && presetSelection.includes(row.ref) && !presetEndpoints[row.ref])) && (
            <PresetModelPrompt accessKey={draft.accessKey}
              open={modelPromptOpen} onOpenChange={setModelPromptOpen} onAdded={recheckLineup} />
          )}
          {presets && <PurposePicker value={purpose} onChange={choosePurpose} companion={newInstall}
            coordinator={starter && { name: starterName ?? starter.name, icon: presetIdentities[starter.ref]?.avatar || starter.icon }}
            disabled={finalizing || lineupPending} />}
          {presets && purpose && purpose !== "other" && purpose !== "companion" && (
            <TeamPanel state={presets} purpose={purpose} size={teamSize} onSize={chooseTeamSize}
              selection={presetSelection} onToggle={togglePreset}
              identities={presetIdentities} onIdentityChange={editPresetIdentity}
              models={teamModels} stepOneModel={connections.connection?.endpoint_id} endpoints={presetEndpoints} onEndpoint={chooseEndpoint}
              onAddModel={() => setModelPromptOpen(true)}
              disabled={finalizing || lineupPending} />
          )}
          {presets && purpose === "other" && <BotPresetsPanel state={presets} models={teamModels} selection={presetSelection} onToggle={togglePreset}
            identities={presetIdentities} onIdentityChange={editPresetIdentity}
            disabled={finalizing || lineupPending} />}
          {presetError && <Notice tone="error">{presetError}</Notice>}
          {(presetError || (!companion && lineupNeedsAttention(plannedRows))) && <button type="button" disabled={lineupPending} onClick={recheckLineup} className="min-h-11 rounded-lg border btn-raised btn-lead px-4 text-body focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
            {presets ? "Check connected models again" : "Reload presets"}
          </button>}
        </>
      )}
    </div>
  );
}
