import { isNewBotSlug, NEW_BOT_SLUG_RULE } from "@/lib/botSlug";
import {
  AudioLines,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  KeyRound,
  Loader2,
  LockKeyhole,
  Network,
  ServerCog,
  UserRoundCog,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { useOpenSetupChat } from "./useOpenSetupChat";
import AppEventStream from "@/app/AppEventStream";
import { VoiceCloningPanel } from "@/lib/voiceCloning/VoiceCloningPanel";
import { SetupProviderAccounts } from "./SetupProviderAccounts";
import { MediaKeysNote } from "./MediaKeysNote";
import IntegrationConnections from "@/app/integrations/IntegrationConnections";
import { isAuthenticatedSession, selectUserById } from "@/lib/selectedUser";
import { toolsApi } from "@/app/tools/api";
import type { ModelAccessPath } from "@/app/tools/api-types";
import { useModelEndpoints } from "@/lib/ui/useModelEndpoints";
import { BackgroundJobsNotice } from "./BackgroundJobsNotice";
import { needsBackgroundModel, providerStepIssue, selectSetupRoute, selectedModelIssue, setupConnectionChoices, setupRouteReady } from "./connectionValidation";
import {
  applyBotPresets,
  applyTenantSeed,
  createInitialAdmin,
  createOrResumeFirstBot,
  firstBotMayExist,
  getAgentRuntime,
  getBotPresets,
  getFirstBotDefaults,
  getSignInPosture,
  getVoiceStatus,
  saveBotPresetSelection,
  TENANT_AGENT_BACKEND,
  type AgentRuntime,
  type BotPresetRow,
  type BotPresetsState,
  type PresetEndpoints,
  type SignInPosture,
  type VoiceStatus,
} from "./api";
import { detectFirstRun, finalizeCopy, hasInitialAdmin, shouldLeaveSetup, welcomeKind } from "./firstRun";
import { EMPTY_DRAFT, FirstBotPanel, type FirstBotDraft } from "./FirstBotPanel";
import { RuntimeStatus } from "./RuntimeStatus";
import { BotIdentityPreview } from "./BotIdentityFields";
import { AccessPanel, signInSummary, voiceSummary } from "./SelectionPanels";
import { BotPresetsPanel } from "./BotPresetsPanel";
import { PresetModelPrompt } from "./PresetModelPrompt";
import {
  PurposePicker,
  TEAM_ENDPOINTS_STORAGE_KEY,
  TEAM_PURPOSE_STORAGE_KEY,
  TEAM_SIZE_STORAGE_KEY,
  TeamPanel,
  presetsByRef,
  readPurpose,
  readTeamEndpoints,
  readTeamSize,
  type SetupPurpose,
} from "./TeamPanel";
import { proposeTeam, suggestedEndpoints, withCoordinator, type TeamSize } from "./teamPlan";
import {
  addLineup,
  cleanEndpoints,
  cleanIdentities,
  lineupNeedsAttention,
  presetModelLabel,
  type TeamModelOption,
  PENDING_LINEUP_STORAGE_KEY,
  PRESET_IDENTITIES_STORAGE_KEY,
  type PresetIdentity,
  readPendingLineup,
  readPresetIdentities,
  selectionAfterLoad,
  serialSaver,
  writePendingLineup,
} from "./presetLineup";

const STEP_STORAGE_KEY = "bawthub-setup-step";
const DRAFT_STORAGE_KEY = "bawthub-setup-first-bot";
/** Legacy exposure/domains draft; only cleared now. */
const PREFERENCES_STORAGE_KEY = "bawthub-setup-preferences";
/** Slug of a first-bot attempt that failed after it may have saved the bot. */
const PENDING_BOT_STORAGE_KEY = "bawthub-setup-pending-bot";
const BOT_MODE_STORAGE_KEY = "bawthub-setup-bot-mode";

/** Re-check a not-ready agent runtime (each check can itself take ~5s). */
const RUNTIME_POLL_MS = 10000;

interface WizardStep {
  title: string;
  shortTitle: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
}

const STEPS: WizardStep[] = [
  {
    title: "Welcome to BawtHub",
    shortTitle: "Welcome",
    description: "A few quick steps: connect an AI account, pick your bots, and you're chatting.",
    icon: ServerCog,
  },
  {
    title: "Your account",
    shortTitle: "Account",
    description: "The first account is the administrator. You can add a password or passkey, or change them, any time under Settings › Profile.",
    icon: UserRoundCog,
  },
  {
    title: "Connect a provider",
    shortTitle: "Providers",
    description: "Your bot needs a model behind it. Connect one provider, then choose the connection you want to use. Other connections are optional.",
    icon: KeyRound,
  },
  {
    title: "Choose your bots",
    shortTitle: "Bots",
    description: "Pick from the starter lineup or create your own bot.",
    icon: Bot,
  },
  {
    title: "Access and voice",
    shortTitle: "Access",
    description: "See how people sign in and reach this install, and whether voice is installed.",
    icon: Network,
  },
  {
    title: "Default voice and cloning",
    shortTitle: "Voices",
    description: "Pick the voice your bots speak with. You can also turn on voice cloning to copy a voice from a short recording; that part is optional and needs a free Hugging Face token.",
    icon: AudioLines,
  },
  {
    title: "Review and finalize",
    shortTitle: "Finalize",
    description: "Review your choices, then create your selected bots or custom bot and enter BawtHub.",
    icon: LockKeyhole,
  },
];

const ADMIN_STEP = 1;
const PROVIDERS_STEP = 2;
const FIRST_BOT_STEP = 3;
const ACCESS_STEP = 4;
const VOICE_CLONING_STEP = 5;

function readStoredStep(): number {
  const stored = Number(window.localStorage.getItem(STEP_STORAGE_KEY));
  if (!Number.isInteger(stored)) return 0;
  return Math.min(Math.max(stored, 0), STEPS.length - 1);
}

function readStoredDraft(): FirstBotDraft {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DRAFT_STORAGE_KEY) ?? "null") as Partial<FirstBotDraft> | null;
    if (!parsed || typeof parsed !== "object") return EMPTY_DRAFT;
    return { ...EMPTY_DRAFT, ...parsed };
  } catch {
    return EMPTY_DRAFT;
  }
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
/** What /setup found: never "clean" once a user or bot exists. */
function WelcomeState({ users, bots }: { users: number | null; bots: number | null }) {
  const kind = welcomeKind(users, bots);
  if (kind === "existing") {
    return (
      <div className="space-y-3">
        <h3 className="text-title font-semibold text-white/85">This install is already set up</h3>
        <p className="max-w-2xl text-reading leading-7 text-white/60">
          {[users !== null && plural(users, "user"), bots !== null && plural(bots, "bot")].filter(Boolean).join(" and ")} already exist. You can review the steps here; nothing is created twice. Change voice, the microphone, the sign-in mode or the address with the installer's Change settings.
        </p>
      </div>
    );
  }
  if (kind === "admin-ready") {
    return (
      <div className="space-y-3">
        <h3 className="text-title font-semibold text-white/85">Your administrator account is ready</h3>
        <p className="max-w-2xl text-reading leading-7 text-white/60">
          Next, connect a provider and create your first bots. Your current step is saved in this browser so you can resume after a reload.
        </p>
      </div>
    );
  }
  if (kind === "clean") {
    return (
      <div className="space-y-3">
        <h3 className="text-title font-semibold text-white/85">This is a new install</h3>
        <p className="max-w-2xl text-reading leading-7 text-white/60">
          This wizard remains the only available route until a bot and the first administrator exist. Your current step is saved in this browser so you can resume after a reload.
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-3" aria-live="polite">
      <h3 className="text-title font-semibold text-white/85">Checking this install…</h3>
      <p className="max-w-2xl text-reading leading-7 text-white/60">
        Your current step is saved in this browser so you can resume after a reload.
      </p>
    </div>
  );
}

function clearWizardStorage() {
  window.localStorage.removeItem(STEP_STORAGE_KEY);
  window.localStorage.removeItem(DRAFT_STORAGE_KEY);
  window.localStorage.removeItem(PREFERENCES_STORAGE_KEY);
  window.localStorage.removeItem(PENDING_BOT_STORAGE_KEY);
  window.localStorage.removeItem(PENDING_LINEUP_STORAGE_KEY);
  window.localStorage.removeItem(BOT_MODE_STORAGE_KEY);
  window.localStorage.removeItem(TEAM_PURPOSE_STORAGE_KEY);
  window.localStorage.removeItem(TEAM_SIZE_STORAGE_KEY);
  window.localStorage.removeItem(TEAM_ENDPOINTS_STORAGE_KEY);
}

export default function SetupPage() {
  const openSetupChat = useOpenSetupChat(clearWizardStorage);
  const [pendingLineup] = useState(() => readPendingLineup(window.localStorage));
  const [localModelIntent, setLocalModelIntent] = useState(false);
  const [stepIndex, setStepIndex] = useState(() => (pendingLineup ? STEPS.length - 1 : readStoredStep()));
  const [botMode, setBotMode] = useState<"presets" | "custom">(() =>
    !pendingLineup && (window.localStorage.getItem(PENDING_BOT_STORAGE_KEY) ||
      window.localStorage.getItem(BOT_MODE_STORAGE_KEY) === "custom") ? "custom" : "presets");
  const [lineupPending, setLineupPending] = useState(pendingLineup !== null);
  const [lineupTarget, setLineupTarget] = useState(pendingLineup?.slug ?? null);
  const [coordinatorMissing, setCoordinatorMissing] = useState(false);
  const [adminId, setAdminId] = useState("");
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [adminSaving, setAdminSaving] = useState(false);
  const [adminCreated, setAdminCreated] = useState(false);
  const [knownUserCount, setKnownUserCount] = useState<number | null>(null);
  const [knownBotCount, setKnownBotCount] = useState<number | null>(null);
  const [supportsOrientation, setSupportsOrientation] = useState(false);
  const canOfferOrientation = supportsOrientation && knownBotCount === 0;
  const [adminError, setAdminError] = useState<string | null>(null);
  const [routes, setRoutes] = useState<ModelAccessPath[] | null>(null);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const routeRefresh = useRef({ issued: 0, applied: 0 });
  const [draft, setDraft] = useState<FirstBotDraft>(readStoredDraft);
  // undefined while loading; null when the server can't report it.
  const [posture, setPosture] = useState<SignInPosture | null | undefined>(undefined);
  const [voice, setVoice] = useState<VoiceStatus | null>(null);
  const [runtime, setRuntime] = useState<AgentRuntime | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [agentCreated, setAgentCreated] = useState(false);
  const [backgroundNoticeSkipped, setBackgroundNoticeSkipped] = useState(false);
  // TASK-3161: a ready keyed route alone doesn't mean jobs run; the notice stays until the server set a model.
  const [backgroundKeyResult, setBackgroundKeyResult] = useState<"model" | "no-model" | null>(null);
  const [seeded, setSeeded] = useState(false);
  const [seedError, setSeedError] = useState<string | null>(null);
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
  const endpoints = useModelEndpoints(seeded ? { kind: "agent", backend: TENANT_AGENT_BACKEND } : null);
  const eligibleEndpoints = (endpoints.data ?? []).filter((endpoint) => endpoint.eligibility?.eligible !== false);
  // A repeated model name gets its account; if the account repeats too (one
  // account, two APIs), its access path instead, so every choice differs.
  const counts = (labels: string[]) => labels.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());
  const nameCounts = counts(eligibleEndpoints.map((endpoint) => endpoint.display_name));
  const withAccount = eligibleEndpoints.map((endpoint) =>
    (nameCounts.get(endpoint.display_name) ?? 0) > 1 && endpoint.connection?.label
      ? `${endpoint.display_name} · ${endpoint.connection.label}`
      : endpoint.display_name);
  const accountCounts = counts(withAccount);
  const teamModels: TeamModelOption[] = eligibleEndpoints.map((endpoint, i) => ({
    id: endpoint.id,
    label: (accountCounts.get(withAccount[i]) ?? 0) > 1 ? `${endpoint.display_name} · ${endpoint.access_path_key}` : withAccount[i],
    vendor: endpoint.access_vendor,
  }));
  const presetName = (row: BotPresetRow) => presetIdentities[row.ref]?.name?.trim() || row.name;
  const modelIssue = selectedModelIssue(draft.endpointId, endpoints.data, routes, providersError ?? endpoints.error?.message ?? null, draft.accessKey);

  const step = STEPS[stepIndex];
  const StepIcon = step.icon;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === STEPS.length - 1;
  // Cloning needs Pocket voice; an install without voice skips the step.
  const skipCloning = voice?.mode === "off";
  // Speech was installed: the bot Setup opens speaks its replies (TASK-3012).
  const speak = voice !== null && voice.mode !== "off";
  const shownSteps = useMemo(
    () => STEPS.map((item, index) => ({ item, index })).filter(({ index }) => !(skipCloning && index === VOICE_CLONING_STEP)),
    [skipCloning],
  );
  const shownPosition = Math.max(0, shownSteps.findIndex(({ index }) => index === stepIndex));
  const progress = ((shownPosition + 1) / shownSteps.length) * 100;
  const moveStep = (delta: 1 | -1) =>
    setStepIndex((current) => {
      let next = current + delta;
      if (skipCloning && next === VOICE_CLONING_STEP) next += delta;
      return Math.min(STEPS.length - 1, Math.max(0, next));
    });
  const adminReady = hasInitialAdmin(adminCreated, knownUserCount);

  // Revisiting /setup on a configured tenant must not create a second admin.
  // A failed count lookup never bypasses the fresh-tenant admin gate.
  useEffect(() => {
    let active = true;
    void detectFirstRun().then(({ snapshot }) => {
      if (active) {
        setKnownUserCount(snapshot.userCount);
        setKnownBotCount(snapshot.botCount);
      }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    window.localStorage.setItem(STEP_STORAGE_KEY, String(stepIndex));
  }, [stepIndex]);

  useEffect(() => {
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  }, [draft]);

  // Only saved choices start checked; recommendations are just badges. A custom
  // bot needs this too: it says whether that bot becomes the coordinator.
  useEffect(() => {
    if (!seeded || presets || stepIndex < FIRST_BOT_STEP) return;
    let active = true;
    void getBotPresets().then((next) => {
      if (!active) return;
      setPresets(next);
      const pending = readPendingLineup(window.localStorage);
      // A chosen purpose proposes its team until a selection has been saved.
      const chosen = readPurpose(window.localStorage);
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
  }, [seeded, presets, stepIndex, presetLoadAttempt]);

  function chooseBotMode(mode: "presets" | "custom") {
    setBotMode(mode);
    setFinalizeError(null);
    window.localStorage.setItem(BOT_MODE_STORAGE_KEY, mode);
  }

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
      const { rows, open, openBot, coordinatorMissing } = await addLineup(window.localStorage, snapshot.selection,
        (selection) => applyBotPresets(selection, fetch, snapshot.guideMe, snapshot.identities, snapshot.endpoints));
      if (!open) {
        window.localStorage.removeItem(PRESET_IDENTITIES_STORAGE_KEY);
        window.localStorage.removeItem(TEAM_ENDPOINTS_STORAGE_KEY);
      }
      setPresetResults(rows);
      setCoordinatorMissing(coordinatorMissing);
      // The server names the bot to open. Only the old custom-first flow (no
      // mode) already created its own bot before the lineup.
      const slug = snapshot.mode === "presets" ? openBot : snapshot.slug ?? openBot;
      if (!open && slug) await openSetupChat(slug, { speak });
      else {
        setLineupTarget(slug);
        writePendingLineup(window.localStorage, { ...snapshot, slug });
      }
    } catch (error) {
      setPresetError(error instanceof Error ? error.message : "Creating the selected bots failed");
    } finally {
      setLineupApplying(false);
      window.dispatchEvent(new CustomEvent("app:bots-updated"));
    }
  }

  // Sign-in and the address are installer settings; read them once.
  useEffect(() => {
    let active = true;
    void getSignInPosture().then((next) => {
      if (active) setPosture(next);
    });
    return () => { active = false; };
  }, []);

  // Voice is an install-time choice; read it once up front so the step list
  // and "Step N of M" are right from the first screen on an install without voice.
  useEffect(() => {
    if (voice) return;
    let active = true;
    void getVoiceStatus().then((next) => {
      if (!active) return;
      setVoice(next);
      // A resumed setup can sit on the cloning step an install without voice skips.
      if (next.mode === "off") setStepIndex((current) => (current === VOICE_CLONING_STEP ? current + 1 : current));
    });
    return () => { active = false; };
  }, [stepIndex, voice]);

  // The agent bridge must answer before an agent can be created. Check from
  // the first-agent step on; keep re-checking only while it isn't ready.
  const runtimeReady = runtime?.ready === true;
  useEffect(() => {
    if (stepIndex < FIRST_BOT_STEP || runtimeReady) return;
    let active = true;
    const check = () => {
      void getAgentRuntime().then((next) => {
        if (active) setRuntime(next);
      });
    };
    check();
    const timer = window.setInterval(check, RUNTIME_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [stepIndex, runtimeReady]);

  // Load optional features and the editable prompt; never overwrite what was typed.
  const firstBotStepReached = stepIndex >= FIRST_BOT_STEP;
  useEffect(() => {
    if (!firstBotStepReached) return;
    let active = true;
    void getFirstBotDefaults().then(
      (defaults) => {
        if (!active) return;
        setSupportsOrientation(defaults.supports_orientation === true);
        setDraft((current) => ({ ...current, systemPrompt: current.systemPrompt || defaults.default_system_prompt }));
      },
      () => undefined, // the prompt field stays editable and required
    );
    return () => { active = false; };
  }, [firstBotStepReached]);

  // The same access-path list the admin catalog uses, filtered to what the
  // tenant's bridge can run; each path carries its credential's live state.
  const refreshProviders = useCallback(async (invalidate = false) => {
    const refresh = routeRefresh.current;
    const request = ++refresh.issued;
    if (invalidate) {
      // A credential write makes all earlier reads suspect, even while the
      // replacement is pending. Hide route choices, not credential controls.
      refresh.applied = request;
      setRoutes(null);
      setProvidersError(null);
    }
    try {
      const { access_paths } = await toolsApi.getModelAccessPaths(undefined, TENANT_AGENT_BACKEND);
      if (request < refresh.applied) return null;
      refresh.applied = request;
      // An unchanged answer keeps the same array, so a background check
      // doesn't re-render the cards or refetch account state.
      setRoutes((current) => current && JSON.stringify(current) === JSON.stringify(access_paths) ? current : access_paths);
      const ready = setupConnectionChoices(access_paths, "").filter(setupRouteReady);
      if (ready.length === 1) setDraft((current) => current.accessKey || current.endpointId !== null
        ? current : selectSetupRoute(current, ready[0].key));
      setProvidersError(null);
      return access_paths;
    } catch (error) {
      if (request < refresh.applied) return null;
      refresh.applied = request;
      setRoutes(null);
      setProvidersError(error instanceof Error ? error.message : "Provider routes failed");
      return null;
    }
  }, []);

  // Providers/first-bot steps read connection state on entry. The connect
  // cards report their own changes (onChanged), and "Check connections again"
  // covers anything done elsewhere; nothing re-checks in the background.
  // Access paths exist only once the seed has run.
  useEffect(() => {
    if (!seeded || stepIndex < PROVIDERS_STEP) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void refreshProviders();
    });
    return () => { cancelled = true; };
  }, [seeded, stepIndex, refreshProviders]);

  // The model library (catalog schema + standard access paths) has to exist
  // before the provider list and the admin model picker have anything to show.
  // Idempotent; once per visit.
  useEffect(() => {
    if (stepIndex < PROVIDERS_STEP || seeded) return;
    let active = true;
    void applyTenantSeed().then(
      () => {
        if (!active) return;
        setSeedError(null);
        setSeeded(true);
      },
      (error: unknown) => {
        if (active) setSeedError(error instanceof Error ? error.message : "Tenant seed failed");
      },
    );
    return () => { active = false; };
  }, [stepIndex, seeded]);

  const draftComplete =
    draft.endpointId !== null &&
    isNewBotSlug(draft.slug) &&
    draft.name.trim().length > 0 &&
    draft.systemPrompt.trim().length > 0;

  const stepBlocker: string | null = (() => {
    if (stepIndex === ADMIN_STEP && !adminReady) {
      return "Save the first administrator before continuing.";
    }
    if (isLast && !adminReady) {
      return "An administrator is required before creating a bot.";
    }
    if (stepIndex === PROVIDERS_STEP) {
      return seedError ?? providerStepIssue(seeded ? routes : null, draft.accessKey, providersError);
    }
    if (isLast && !runtimeReady) {
      return runtime ? "The bot service isn't answering yet." : "Checking the bot service…";
    }
    if ((stepIndex === FIRST_BOT_STEP || isLast) && !lineupPending) {
      if (botMode === "presets") {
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
      } else {
        if (modelIssue) return modelIssue;
        if (!draftComplete) {
          if (draft.endpointId === null) return "Choose a model for your bot.";
          if (!draft.name.trim()) return "Give the bot a name.";
          if (!isNewBotSlug(draft.slug)) return NEW_BOT_SLUG_RULE;
          return "System prompt is required.";
        }
      }
    }
    return null;
  })();

  async function saveInitialAdmin() {
    setAdminSaving(true);
    setAdminError(null);
    try {
      await createInitialAdmin({ entityId: adminId, displayName: adminName, email: adminEmail });
      // Act as the new admin through the same live validator as the gate, so
      // the remaining setup calls carry a real subject (TASK-1337). Signed-in
      // sessions keep their authenticated actor.
      const normalizedId = adminId.trim().toLowerCase();
      if (!(await selectUserById(normalizedId)) && !isAuthenticatedSession()) {
        throw new Error("Administrator saved, but it isn't listed yet. Try again.");
      }
      setAdminCreated(true);
    } catch (error) {
      setAdminError(error instanceof Error ? error.message : "Administrator setup failed");
    } finally {
      setAdminSaving(false);
    }
  }

  async function recheckModel() {
    const [freshPaths, freshEndpoints] = await Promise.all([refreshProviders(), endpoints.refetch()]);
    const issue = selectedModelIssue(draft.endpointId, freshEndpoints.data, freshPaths, freshEndpoints.error?.message ?? (!freshPaths ? "Connection check failed. Try again." : null), draft.accessKey);
    setFinalizeError(issue);
    return issue;
  }

  async function finalize() {
    setFinalizing(true);
    setFinalizeError(null);
    try {
      const adminStatus = await detectFirstRun();
      if (!adminStatus.snapshot.userCount) {
        throw new Error("Could not confirm an administrator. Save the first administrator before creating a bot.");
      }
      if (botMode === "presets") {
        // Save the exact snapshot before sending it. A retry must not read a
        // newer selection written by another tab or an optional import.
        presetSaver.current?.request(presetSelection);
        await presetSaver.current?.flush();
        writePendingLineup(window.localStorage, {
          slug: null, mode: "presets", selection: presetSelection,
          ...(cleanIdentities(presetIdentities, presetSelection) ? { identities: cleanIdentities(presetIdentities, presetSelection) } : {}),
          ...(cleanEndpoints(presetEndpoints, presetSelection) ? { endpoints: cleanEndpoints(presetEndpoints, presetSelection) } : {}),
          ...(supportsOrientation && adminStatus.snapshot.botCount === 0 ? { guideMe: draft.guideMe ?? true } : {}),
        });
        setLineupPending(true);
        await applyLineup();
        return;
      }
      const issue = await recheckModel();
      if (issue) throw new Error(issue);
      const pendingSlug = window.localStorage.getItem(PENDING_BOT_STORAGE_KEY);
      const slug = draft.slug.trim().toLowerCase();
      // Record in-flight work before the POST, including a tab reload while
      // the response is pending. Do not treat this attempt as its own replay.
      window.localStorage.setItem(PENDING_BOT_STORAGE_KEY, slug);
      try {
        await createOrResumeFirstBot({
          endpointId: draft.endpointId,
          slug,
          name: draft.name,
          description: draft.description,
          systemPrompt: draft.systemPrompt,
          avatar: draft.avatar,
          color: draft.color,
          ...(canOfferOrientation && adminStatus.snapshot.botCount === 0 ? { guideMe: draft.guideMe ?? true } : {}),
          // Records what the installer set up; the wizard can't change it.
          voiceEnabled: voice !== null && voice.mode !== "off",
        }, pendingSlug);
      } catch (error) {
        if (!firstBotMayExist(error)) {
          if (pendingSlug !== null) window.localStorage.setItem(PENDING_BOT_STORAGE_KEY, pendingSlug);
          else window.localStorage.removeItem(PENDING_BOT_STORAGE_KEY);
        }
        throw error;
      }
      window.localStorage.removeItem(PENDING_BOT_STORAGE_KEY);
      setAgentCreated(true);
      window.dispatchEvent(new CustomEvent("app:bots-updated"));
      if (shouldLeaveSetup(await detectFirstRun())) await openSetupChat(slug, { speak });
    } catch (error) {
      const message = error instanceof Error ? error.message : "First bot setup failed";
      // The bridge went away after the last check: re-arm the runtime gate.
      if (message.startsWith("Agent runtime not ready")) setRuntime(null);
      setFinalizeError(message);
    } finally {
      setFinalizing(false);
    }
  }

  return (
    <main className="app-page-background h-dvh overflow-x-hidden overflow-y-auto text-white">
      <div className="mx-auto flex min-h-full w-full max-w-7xl flex-col px-4 py-5 sm:px-6 sm:py-8 lg:px-8">
        <header className="mb-6 flex items-center gap-3 sm:mb-8">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-cyan-300/20 bg-cyan-300/10 text-cyan-200">
            <ServerCog className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <p className="text-body font-medium text-cyan-200">First-run setup</p>
            <h1 className="truncate text-subtitle font-semibold text-white/90 sm:text-heading">Configure BawtHub</h1>
          </div>
        </header>

        <div className="grid flex-1 gap-5 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-8">
          <aside aria-label="Setup progress" className="rounded-2xl border border-white/10 bg-slate-950/55 p-4 lg:self-start">
            <div className="mb-4">
              <div className="mb-2 flex items-center justify-between text-body">
                <span className="font-medium text-white/80">Step {shownPosition + 1} of {shownSteps.length}</span>
                <span className="text-white/55">{Math.round(progress)}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
                <div className="h-full rounded-full bg-cyan-300 transition-transform duration-200 motion-reduce:transition-none" style={{ transform: `translateX(${progress - 100}%)` }} />
              </div>
            </div>

            <ol className="grid grid-cols-6 gap-2 lg:grid-cols-1" aria-label="Wizard steps">
              {shownSteps.map(({ item, index }, position) => {
                const complete = index < stepIndex;
                const current = index === stepIndex;
                return (
                  <li key={item.shortTitle} aria-current={current ? "step" : undefined} className="min-w-0">
                    <div className={`flex min-h-11 items-center justify-center gap-3 rounded-xl border px-2 text-body lg:justify-start lg:px-3 ${current ? "border-cyan-300/30 bg-cyan-300/10 text-white/90" : "border-transparent text-white/50"}`}>
                      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${complete ? "bg-emerald-300/15 text-emerald-200" : current ? "bg-cyan-300/15 text-cyan-200" : "bg-white/5"}`}>
                        {complete ? <Check className="h-4 w-4" /> : position + 1}
                      </span>
                      <span className="hidden truncate lg:block">{item.shortTitle}</span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </aside>

          <section className="flex min-w-0 flex-col rounded-2xl border border-white/10 bg-slate-950/70 p-5 shadow-2xl shadow-slate-950/40 sm:p-8">
            <div className="flex flex-1 flex-col">
              <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-cyan-200">
                <StepIcon className="h-6 w-6" />
              </div>
              <p className="mb-2 text-body font-medium uppercase tracking-[0.18em] text-cyan-200/80">{step.shortTitle}</p>
              <h2 className="max-w-2xl text-heading font-semibold text-white/90 sm:text-display">{step.title}</h2>
              <p className="mt-3 max-w-2xl text-reading leading-7 text-white/65">{step.description}</p>

              <div className="mt-8 rounded-xl border border-dashed border-white/15 bg-white/[0.025] p-5 sm:p-6">
                {stepIndex === 0 ? (
                  <WelcomeState users={knownUserCount} bots={knownBotCount} />
                ) : stepIndex === 1 && !adminCreated && knownUserCount !== null && knownUserCount > 0 ? (
                  <div className="space-y-2">
                    <h3 className="text-title font-semibold text-white/85">Your account is ready</h3>
                    <p className="max-w-2xl text-reading leading-7 text-white/60">
                      You're signed in as the administrator, so there's nothing to do here. Press Continue to go on.
                    </p>
                  </div>
                ) : stepIndex === 1 ? (
                  <form
                    className="space-y-5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void saveInitialAdmin();
                    }}
                  >
                    <div className="space-y-2">
                      <h3 className="text-title font-semibold text-white/85">Create the first administrator</h3>
                      <p className="max-w-2xl text-reading leading-7 text-white/60">
                        This becomes your profile, and you're the administrator. Add a password or passkey for it afterwards under Settings › Profile.
                      </p>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <label className="space-y-2 text-body font-medium text-white/75">
                        <span>Administrator ID</span>
                        <input
                          value={adminId}
                          onChange={(event) => {
                            setAdminId(event.target.value);
                            setAdminCreated(false);
                          }}
                          autoComplete="username"
                          required
                          placeholder="e.g. alex"
                          className="min-h-11 w-full rounded-xl border border-white/15 bg-slate-950/70 px-4 text-reading text-white/90 outline-none placeholder:text-white/30 focus-visible:ring-2 focus-visible:ring-cyan-300"
                        />
                      </label>
                      <label className="space-y-2 text-body font-medium text-white/75">
                        <span>Display name</span>
                        <input
                          value={adminName}
                          onChange={(event) => {
                            setAdminName(event.target.value);
                            setAdminCreated(false);
                          }}
                          autoComplete="name"
                          required
                          placeholder="Your name"
                          className="min-h-11 w-full rounded-xl border border-white/15 bg-slate-950/70 px-4 text-reading text-white/90 outline-none placeholder:text-white/30 focus-visible:ring-2 focus-visible:ring-cyan-300"
                        />
                      </label>
                    </div>
                    <label className="block max-w-xl space-y-2 text-body font-medium text-white/75">
                      <span>Email for future sign-in mapping <span className="text-white/40">(optional)</span></span>
                      <input
                        type="email"
                        value={adminEmail}
                        onChange={(event) => {
                          setAdminEmail(event.target.value);
                          setAdminCreated(false);
                        }}
                        autoComplete="email"
                        placeholder="you@example.com"
                        className="min-h-11 w-full rounded-xl border border-white/15 bg-slate-950/70 px-4 text-reading text-white/90 outline-none placeholder:text-white/30 focus-visible:ring-2 focus-visible:ring-cyan-300"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={adminSaving}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-cyan-300/30 bg-cyan-300/10 px-5 text-reading font-semibold text-cyan-100 transition-colors hover:bg-cyan-300/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {adminSaving && <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" />}
                      {adminCreated ? "Administrator saved" : adminSaving ? "Saving…" : "Save administrator"}
                    </button>
                    {adminError && <div role="alert" className="text-body leading-6 text-red-200">{adminError}</div>}
                    {adminCreated && <div className="text-body leading-6 text-emerald-200">Administrator profile created.</div>}
                  </form>
                ) : stepIndex === PROVIDERS_STEP ? (
                  <div className="space-y-5">
                    <div className="space-y-2">
                      <h3 className="text-title font-semibold text-white/85">Provider accounts</h3>
                      <p className="max-w-2xl text-reading leading-7 text-white/60">
                        Connect one provider for your first bot using a subscription, an API key or your own Ollama or llama.cpp server. Credentials stay encrypted.
                      </p>
                    </div>
                    {localModelIntent && (
                      <p role="status" className="max-w-2xl rounded-lg border border-cyan-300/20 bg-cyan-300/5 px-4 py-3 text-body leading-6 text-cyan-50/85">
                        To use a local model for titles, summaries and recall, install Ollama on this computer
                        (<a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer" className="text-cyan-200 underline underline-offset-4">ollama.com/download</a>),
                        then connect it on the Ollama card below and choose Continue. If you already run a llama.cpp server, connect that on the llama.cpp server card instead.
                      </p>
                    )}
                    {(providersError ?? seedError) && <div role="alert" className="rounded-lg border border-amber-300/20 bg-amber-300/5 px-4 py-3 text-body leading-6 text-amber-100/85">{providersError ?? seedError}</div>}
                    <SetupProviderAccounts routes={routes} routesError={providersError} selected={draft.accessKey}
                      onSelect={(accessKey) => setDraft((current) => selectSetupRoute(current, accessKey))}
                      onChanged={() => void refreshProviders(true)} />
                    <MediaKeysNote />
                    <details className="border-t border-white/10 pt-3">
                      <summary className="min-h-11 cursor-pointer rounded-lg py-2.5 text-body text-white/75 focus-visible:outline-2 focus-visible:outline-cyan-300">Optional integrations</summary>
                      <IntegrationConnections returnTo="/setup" includeOperatorOnly={false} linkRows={false} />
                    </details>
                  </div>
                ) : stepIndex === FIRST_BOT_STEP ? (
                  <div className="space-y-6">
                    <RuntimeStatus runtime={runtime} lineup={botMode === "presets"} />
                    <div className="flex flex-wrap gap-2" role="group" aria-label="How to create bots">
                      {([ ["presets", "Choose presets"], ["custom", "Create a custom bot"] ] as const).map(([mode, label]) => (
                        <button key={mode} type="button" aria-pressed={botMode === mode} disabled={lineupPending || agentCreated || finalizing}
                          onClick={() => chooseBotMode(mode)}
                          className={`min-h-11 rounded-lg border px-4 text-body focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50 ${botMode === mode ? "border-cyan-300/40 bg-cyan-300/10 text-white" : "border-white/20 text-white/75"}`}>
                          {label}
                        </button>
                      ))}
                    </div>
                    {seeded ? botMode === "custom" && (
                      <FirstBotPanel draft={draft} onChange={setDraft} connectionIssue={modelIssue}
                        becomesCoordinator={presets?.coordinator_required}
                        onFixConnection={() => setStepIndex(PROVIDERS_STEP)}
                        onRecheck={() => void recheckModel()} />
                    ) : (
                      <div
                        role={seedError ? "alert" : undefined}
                        aria-live="polite"
                        className={`rounded-lg border px-4 py-3 text-body leading-6 ${seedError ? "border-red-400/25 bg-red-400/5 text-red-100/85" : "border-white/10 bg-white/[0.025] text-white/60"}`}
                      >
                        {seedError ?? "Preparing the model library…"}
                      </div>
                    )}
                    {seeded && botMode === "presets" && (
                      <>
                        {endpoints.isSuccess && !lineupPending && (!endpoints.data.some((endpoint) => endpoint.eligibility?.eligible !== false)
                          // Only a model added for background jobs: it is never the team's default (TASK-3524).
                          || presets?.plan.some((row) => row.code === "no_chat_model" && presetSelection.includes(row.ref) && !presetEndpoints[row.ref])) && (
                          <PresetModelPrompt accessKey={draft.accessKey}
                            open={modelPromptOpen} onOpenChange={setModelPromptOpen} onAdded={() => {
                            setPresetError(null);
                            if (presets) presetSaver.current?.request(presetSelection);
                            else setPresetLoadAttempt((attempt) => attempt + 1);
                          }} />
                        )}
                        {presets && <PurposePicker value={purpose} onChange={choosePurpose} disabled={finalizing || lineupPending} />}
                        {presets && (purpose === "software" || purpose === "everyday") && (
                          <TeamPanel state={presets} purpose={purpose} size={teamSize} onSize={chooseTeamSize}
                            selection={presetSelection} onToggle={togglePreset}
                            identities={presetIdentities} onIdentityChange={editPresetIdentity}
                            models={teamModels} endpoints={presetEndpoints} onEndpoint={chooseEndpoint}
                            onAddModel={() => setModelPromptOpen(true)}
                            disabled={finalizing || lineupPending} />
                        )}
                        {presets && purpose === "other" && <BotPresetsPanel state={presets} models={teamModels} selection={presetSelection} onToggle={togglePreset}
                          identities={presetIdentities} onIdentityChange={editPresetIdentity}
                          disabled={finalizing || lineupPending} />}
                        {presetError && <div role="alert" className="rounded-lg border border-red-300/20 bg-red-300/5 px-4 py-3 text-body text-red-100/85">{presetError}</div>}
                        <button type="button" disabled={lineupPending} onClick={() => {
                          setPresetError(null);
                          if (presets) presetSaver.current?.request(presetSelection);
                          else setPresetLoadAttempt((attempt) => attempt + 1);
                        }} className="min-h-11 rounded-lg border border-white/20 px-4 text-body text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
                          {presets ? "Check connected models again" : "Reload presets"}
                        </button>
                      </>
                    )}
                  </div>
                ) : stepIndex === ACCESS_STEP ? (
                  <AccessPanel posture={posture} voice={voice} />
                ) : stepIndex === VOICE_CLONING_STEP ? (
                  <>
                    {/* Setup has no app shell; mount the one stream so the
                        download progress arrives as voice_cloning changes. */}
                    <AppEventStream />
                    <VoiceCloningPanel variant="setup" />
                  </>
                ) : (
                  <div className="space-y-4" aria-live="polite">
                    <h3 className="text-title font-semibold text-white/85">{lineupPending ? "Finish the lineup" : botMode === "custom" ? "Review your custom bot" : "Review your selected bots"}</h3>
                    {/* "Ready" would contradict the failed rows below it. */}
                    {!(runtimeReady && presetResults && lineupNeedsAttention(presetResults)) &&
                      <RuntimeStatus runtime={runtime} lineup={botMode === "presets"} />}
                    {botMode === "custom" && <BotIdentityPreview draft={draft} />}
                    {botMode === "presets" && !lineupPending && (
                      <ul className="space-y-2 text-body text-white/80">
                        {presets?.plan.filter((row) => presetSelection.includes(row.ref)).map((row) => (
                          <li key={row.ref}>{presetName(row)} · {presetModelLabel(row, teamModels) ?? row.reason ?? "Checking model…"}</li>
                        ))}
                      </ul>
                    )}
                    {canOfferOrientation && !lineupPending && (
                      <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-white/15 bg-white/[0.025] px-4 py-3 text-body">
                        <input type="checkbox" checked={draft.guideMe ?? true} disabled={finalizing || agentCreated}
                          onChange={(event) => setDraft({ ...draft, guideMe: event.target.checked })}
                          aria-describedby="setup-guide-description"
                          className="mt-1 size-4 shrink-0 accent-cyan-300 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-300" />
                        <span>
                          <span className="block font-medium text-white/90">Guide me through BawtHub</span>
                          <span id="setup-guide-description" className="mt-1 block text-white/65">{finalizeCopy(botMode === "presets").guide}</span>
                        </span>
                      </label>
                    )}
                    {botMode === "custom" && <p className="text-body text-white/70">Model: {(teamModels.find((model) => model.id === draft.endpointId)?.label ?? draft.modelKey) || "No model selected"}</p>}
                    <dl className="flex flex-wrap gap-x-6 gap-y-1 rounded-lg border border-white/10 bg-white/[0.025] p-3 text-body">
                      <div className="flex gap-2"><dt className="text-white/45">Sign-in:</dt> <dd className="font-medium text-white/80">{signInSummary(posture)}</dd></div>
                      <div className="flex gap-2"><dt className="text-white/45">Voice:</dt> <dd className="font-medium text-white/80">{voiceSummary(voice)}</dd></div>
                    </dl>
                    {!lineupPending && !backgroundNoticeSkipped && backgroundKeyResult !== "model"
                      && (backgroundKeyResult === "no-model" || needsBackgroundModel(routes)) && (
                      <BackgroundJobsNotice keySavedWithoutModel={backgroundKeyResult === "no-model"}
                        onAdded={(model) => { setBackgroundKeyResult(model ? "model" : "no-model"); void refreshProviders(true); }}
                        onSkip={() => setBackgroundNoticeSkipped(true)}
                        onUseLocal={() => { setLocalModelIntent(true); setStepIndex(PROVIDERS_STEP); }} />
                    )}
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
                          {lineupTarget && <button type="button" disabled={lineupApplying || !adminReady} onClick={() => void openSetupChat(lineupTarget, { speak })}
                            className="min-h-11 rounded-lg border border-white/20 px-4 text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
                            Open BawtHub
                          </button>}
                          <button type="button" disabled={lineupApplying} onClick={() => {
                            window.localStorage.removeItem(PENDING_LINEUP_STORAGE_KEY);
                            setLineupPending(false);
                            setLineupTarget(null);
                            setCoordinatorMissing(false);
                            setPresetResults(null);
                            setPresetError(null);
                            setStepIndex(FIRST_BOT_STEP);
                          }} className="min-h-11 rounded-lg border border-white/20 px-4 text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
                            Change selection
                          </button>
                        </div>
                      </div>
                    )}
                    {(modelIssue || finalizeError) && <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={finalizing} onClick={() => setStepIndex(FIRST_BOT_STEP)} className="min-h-11 rounded-lg border border-white/20 px-4 text-body text-cyan-100 disabled:opacity-40">Review model and connection</button>
                      <button type="button" onClick={() => void recheckModel()} className="min-h-11 rounded-lg border border-white/20 px-4 text-body text-cyan-100">Check again</button>
                      <p className="w-full text-body text-white/65">{finalizeCopy(botMode === "presets").kept}</p>
                    </div>}
                    {finalizeError && (
                      <div role="alert" className="rounded-lg border border-red-300/20 bg-red-300/5 px-4 py-3 text-body leading-6 text-red-100/85">
                        {finalizeError}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-8 flex flex-col-reverse gap-3 border-t border-white/10 pt-5 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                onClick={() => moveStep(-1)}
                disabled={isFirst || finalizing || lineupApplying}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-white/15 px-5 text-reading font-medium text-white/75 transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-5 w-5" />
                Back
              </button>
              <div className="flex flex-col items-stretch gap-2 sm:items-end">
                {stepBlocker && <span className="text-body text-amber-100/80">{stepBlocker}</span>}
                <button
                  type="button"
                  onClick={() => {
                    if (isLast) void finalize();
                    else moveStep(1);
                  }}
                  disabled={finalizing || lineupApplying || Boolean(stepBlocker) || (isLast && (lineupPending || agentCreated))}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-cyan-300 px-5 text-reading font-semibold text-slate-950 transition-colors hover:bg-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-100 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {finalizing ? (
                    <>
                      <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" />
                      Creating bot…
                    </>
                  ) : (
                    <>
                      {isLast ? (agentCreated ? "Bot created" : "Finish setup") : isFirst ? "Start setup" : "Continue"}
                      {!isLast && <ChevronRight className="h-5 w-5" />}
                    </>
                  )}
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
