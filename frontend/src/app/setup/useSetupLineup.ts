import { useEffect, useRef, useState } from "react";
import { applyBotPresets, getBotPresets, saveBotPresetSelection, type BotPresetRow, type BotPresetsState, type PresetEndpoints } from "./api";
import { TEAM_ENDPOINTS_STORAGE_KEY, TEAM_PURPOSE_STORAGE_KEY, TEAM_SIZE_STORAGE_KEY, presetsByRef, readPurpose, readTeamEndpoints, readTeamSize, type SetupPurpose } from "./TeamPanel";
import { proposeTeam, startingCoordinator, suggestedEndpoints, withCoordinator, type TeamSize } from "./teamPlan";
import { addLineup, cleanEndpoints, cleanIdentities, type TeamModelOption, PENDING_LINEUP_STORAGE_KEY, PRESET_IDENTITIES_STORAGE_KEY, type PresetIdentity, readPendingLineup, readPresetIdentities, selectionAfterLoad, serialSaver, writePendingLineup } from "./presetLineup";
import { emitAppEvent } from "@/lib/appEvents";
import type { FirstJob } from "./firstJob";

interface SetupLineupInput {
  /** A lineup an earlier visit sent and never saw finish. */
  pendingLineup: ReturnType<typeof readPendingLineup>;
  pastConnect: boolean;
  seeded: boolean;
  teamModels: TeamModelOption[];
  openBot: (slug: string, start: boolean) => Promise<void>;
}

/** The starter team: what is offered, what is chosen, and creating it. */
export function useSetupLineup({ pendingLineup, pastConnect, seeded, teamModels, openBot }: SetupLineupInput) {
  const [lineupPending, setLineupPending] = useState(pendingLineup !== null);
  const [lineupTarget, setLineupTarget] = useState(pendingLineup?.slug ?? null);
  const [coordinatorMissing, setCoordinatorMissing] = useState(false);
  const [presets, setPresets] = useState<BotPresetsState | null>(null);
  const [presetLoadAttempt, setPresetLoadAttempt] = useState(0);
  const [presetSelection, setPresetSelection] = useState<string[]>(pendingLineup?.selection ?? []);
  const [presetIdentities, setPresetIdentities] = useState<Record<string, PresetIdentity>>(() =>
    pendingLineup?.identities ?? readPresetIdentities(window.localStorage));
  const [presetError, setPresetError] = useState<string | null>(null);
  // Opens once on its own when nothing can run the team; a row's "Add a chat model" reopens it.
  const [modelPromptOpen, setModelPromptOpen] = useState(true);
  const [presetResults, setPresetResults] = useState<BotPresetRow[] | null>(null);
  const [lineupApplying, setLineupApplying] = useState(false);
  const [purpose, setPurpose] = useState<SetupPurpose | null>(() => readPurpose(window.localStorage));
  const [teamSize, setTeamSize] = useState<TeamSize>(() => readTeamSize(window.localStorage));
  const [presetEndpoints, setPresetEndpoints] = useState<PresetEndpoints>(() =>
    pendingLineup?.endpoints ?? readTeamEndpoints(window.localStorage));
  const endpointsRef = useRef(presetEndpoints);
  // One save at a time, newest choice last; the plan and selection follow the
  // latest confirmed write, sent with the newest model choices.
  const presetSaver = useRef<ReturnType<typeof serialSaver<string[], BotPresetsState>> | null>(null);
  presetSaver.current ??= serialSaver((selection: string[]) =>
    saveBotPresetSelection(selection, fetch, cleanEndpoints(endpointsRef.current, selection)), (state) => {
    setPresets(state);
    setPresetSelection(state.selection);
  }, (error) => {
    setPresetError(error instanceof Error ? error.message : "Saving the bot lineup failed");
  });
  const presetName = (row: BotPresetRow) => presetIdentities[row.ref]?.name?.trim() || row.name;
  // The bot the person will talk to.
  const starter = startingCoordinator(presetSelection, presets ? [...presetsByRef(presets).values()] : []);
  const starterName = starter && (presetIdentities[starter.ref]?.name?.trim() || starter.name);
  const plannedRows = presets?.plan.filter((row) => presetSelection.includes(row.ref)) ?? [];

  // Only saved choices start checked; recommendations are just badges. A custom
  // bot needs this too: it says whether that bot becomes the coordinator.
  useEffect(() => {
    if (!seeded || presets || !pastConnect) return;
    let active = true;
    void getBotPresets().then((next) => {
      if (!active) return;
      setPresets(next);
      const pending = readPendingLineup(window.localStorage);
      // A chosen purpose proposes its team until a selection has been saved.
      // A new install starts with its coordinator alone.
      let chosen = readPurpose(window.localStorage);
      if (!chosen && !pending && !next.stored && next.coordinator_required) {
        chosen = "solo";
        setPurpose(chosen);
        window.localStorage.setItem(TEAM_PURPOSE_STORAGE_KEY, chosen);
      }
      if (!pending && !next.stored && chosen) {
        const offered = [...presetsByRef(next).values()];
        const selection = chosen === "other" ? withCoordinator([], offered, next.coordinator_required)
          : proposeTeam(offered, chosen, readTeamSize(window.localStorage)).filter((m) => m.proposed).map((m) => m.ref);
        setPresetSelection(selection);
        presetSaver.current?.request(selection);
      } else setPresetSelection(selectionAfterLoad(pending, next));
    }).catch((error: unknown) => {
      if (active) setPresetError(error instanceof Error ? error.message : "Could not load the bot lineup.");
    });
    return () => { active = false; };
  }, [seeded, presets, pastConnect, presetLoadAttempt]);

  function togglePreset(ref: string) {
    const next = presetSelection.includes(ref)
      ? presetSelection.filter((item) => item !== ref)
      : [...presetSelection, ref];
    setPresetSelection(next);
    setPresetError(null);
    presetSaver.current?.request(next);
  }

  function editPresetIdentity(ref: string, fields: PresetIdentity) {
    const next = { ...presetIdentities, [ref]: fields };
    setPresetIdentities(next);
    window.localStorage.setItem(PRESET_IDENTITIES_STORAGE_KEY, JSON.stringify(next));
  }

  /** Checks the proposed team for a purpose and gives reviewers their starting model. */
  function proposeLineup(state: BotPresetsState, nextPurpose: SetupPurpose, size: TeamSize) {
    const offered = [...presetsByRef(state).values()];
    if (nextPurpose === "other") {
      // Keeps what is checked; a new install still starts with a coordinator.
      const selection = withCoordinator(presetSelection, offered, state.coordinator_required);
      if (selection === presetSelection) return;
      setPresetSelection(selection);
      presetSaver.current?.request(selection);
      return;
    }
    const members = proposeTeam(offered, nextPurpose, size);
    const selection = members.filter((m) => m.proposed).map((m) => m.ref);
    const suggested = suggestedEndpoints(members, new Set(selection), teamModels);
    setTeamEndpoints(suggested);
    setPresetSelection(selection);
    setPresetError(null);
    presetSaver.current?.request(selection);
  }

  function choosePurpose(next: SetupPurpose) {
    setPurpose(next);
    window.localStorage.setItem(TEAM_PURPOSE_STORAGE_KEY, next);
    if (presets && next !== purpose) proposeLineup(presets, next, teamSize);
  }

  function chooseTeamSize(size: TeamSize) {
    setTeamSize(size);
    window.localStorage.setItem(TEAM_SIZE_STORAGE_KEY, size);
    if (presets && purpose) proposeLineup(presets, purpose, size);
  }

  function setTeamEndpoints(next: PresetEndpoints) {
    endpointsRef.current = next;
    setPresetEndpoints(next);
    window.localStorage.setItem(TEAM_ENDPOINTS_STORAGE_KEY, JSON.stringify(next));
  }

  function chooseEndpoint(ref: string, id: number | null) {
    const next = { ...presetEndpoints };
    if (id === null) delete next[ref];
    else next[ref] = id;
    setTeamEndpoints(next);
    presetSaver.current?.request(presetSelection);
  }

  /** The snapshot is written before the POST; a lost response is safe to retry. */
  async function applyLineup() {
    const snapshot = readPendingLineup(window.localStorage);
    if (!snapshot) return;
    setLineupApplying(true);
    setPresetError(null);
    try {
      const { rows, open, openBot: named, coordinatorMissing } = await addLineup(window.localStorage, snapshot.selection,
        (selection) => applyBotPresets(selection, fetch, snapshot.firstJob, snapshot.identities, snapshot.endpoints));
      if (!open) {
        window.localStorage.removeItem(PRESET_IDENTITIES_STORAGE_KEY);
        window.localStorage.removeItem(TEAM_ENDPOINTS_STORAGE_KEY);
      }
      setPresetResults(rows);
      setCoordinatorMissing(coordinatorMissing);
      // The server names the bot to open. Only the old custom-first flow (no
      // mode) already created its own bot before the lineup.
      const slug = snapshot.mode === "presets" ? named : snapshot.slug ?? named;
      if (!open && slug) await openBot(slug, !!snapshot.firstJob);
      else {
        setLineupTarget(slug);
        writePendingLineup(window.localStorage, { ...snapshot, slug });
      }
    } catch (error) {
      setPresetError(error instanceof Error ? error.message : "Creating the selected bots failed");
    } finally {
      setLineupApplying(false);
      emitAppEvent("app:bots-updated");
    }
  }

  /** Reads the choices against the connected models again, or loads them if that failed. */
  function recheckLineup() {
    setPresetError(null);
    if (presets) presetSaver.current?.request(presetSelection);
    else setPresetLoadAttempt((attempt) => attempt + 1);
  }

  /** Plans the lineup again, for a new connection. */
  const replanLineup = () => setPresets(null);

  /** Creates the chosen bots, with the first job for the one the person talks to. */
  async function createLineup(firstJob: FirstJob | null) {
    // Save the exact snapshot before sending it. A retry must not read a
    // newer selection written by another tab or an optional import.
    presetSaver.current?.request(presetSelection);
    await presetSaver.current?.flush();
    writePendingLineup(window.localStorage, {
      slug: null, mode: "presets", selection: presetSelection,
      ...(cleanIdentities(presetIdentities, presetSelection) ? { identities: cleanIdentities(presetIdentities, presetSelection) } : {}),
      ...(cleanEndpoints(presetEndpoints, presetSelection) ? { endpoints: cleanEndpoints(presetEndpoints, presetSelection) } : {}),
      ...(firstJob ? { firstJob } : {}),
    });
    setLineupPending(true);
    await applyLineup();
  }

  /** Drops the unfinished lineup so the choices can be edited. */
  function changeSelection() {
    window.localStorage.removeItem(PENDING_LINEUP_STORAGE_KEY);
    setLineupPending(false);
    setLineupTarget(null);
    setCoordinatorMissing(false);
    setPresetResults(null);
    setPresetError(null);
  }

  /** What stops this lineup from being created, in words; null when nothing does. */
  function lineupIssue(): string | null {
    if (!presets) return presetError ? "Retry the lineup or choose a custom bot." : "Loading the bot lineup…";
    if (!purpose && !presetSelection.length) return "Choose what you'll use BawtHub for.";
    if (!presetSelection.length) return "Select at least one bot or create a custom bot.";
    if (!presets.plan.some((row) => presetSelection.includes(row.ref) &&
      (row.action === "create" || row.action === "skip"))) return "No selected preset is ready yet. Check your provider connection.";
    // A taken name is fixed by a rename, which this saved plan doesn't know about.
    const refs = presetsByRef(presets);
    const waiting = presets.coordinator_required && !presets.plan.some((row) => presetSelection.includes(row.ref) &&
      refs.get(row.ref)?.coordinates && (row.action === "create" || row.code === "name_taken"));
    if (waiting && [...refs.values()].some((preset) => preset.coordinates)) {
      return "Your coordinator isn't ready yet. Choose a model it can run on.";
    }
    return null;
  }

  return {
    lineupPending, lineupTarget, lineupApplying, coordinatorMissing, applyLineup, createLineup, replanLineup, changeSelection, lineupIssue,
    presets, presetSelection, presetIdentities, presetEndpoints, presetError, presetResults, presetName, starter, starterName, plannedRows,
    togglePreset, editPresetIdentity, chooseEndpoint, recheckLineup,
    purpose, choosePurpose, teamSize, chooseTeamSize, modelPromptOpen, setModelPromptOpen,
  };
}

export type SetupLineup = ReturnType<typeof useSetupLineup>;
