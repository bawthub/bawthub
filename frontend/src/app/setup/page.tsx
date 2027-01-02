import { isNewBotSlug, NEW_BOT_SLUG_RULE } from "@/lib/botSlug";
import { Check, ChevronLeft, ChevronRight, Loader2, ServerCog } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BACKUP_KEY_NOT_SAVED, backupKeyBlocker, useBackupKey } from "@/app/backupKey/useBackupKey";
import { SECONDARY } from "@/app/start/styles";
import { emitAppEvent } from "@/lib/appEvents";
import { Notice } from "@/lib/ui/Notice";
import { AccountStep } from "./AccountStep";
import { createOrResumeFirstBot, firstBotMayExist, getFirstBotDefaults, SetupRequestError, type FirstBotInput } from "./api";
import { BackupKeyStep } from "./BackupKeyStep";
import { BotsStep, type BotMode } from "./BotsStep";
import type { ReadyConnection } from "./connection";
import { companionInput, useCompanion } from "./companion";
import { CompanionStep } from "./CompanionStep";
import { ConnectStep } from "./ConnectStep";
import { setupRouteReady } from "./connectionValidation";
import { FinishStep } from "./FinishStep";
import { useTopicCheck } from "@/app/start/useTopicCheck";
import { chosenFirstJob, cleanFirstJob, FIRST_JOB_BLOCKER, FIRST_JOB_STORAGE_KEY, readFirstJob, type FirstJob, type FirstJobDraft } from "./firstJob";
import { detectFirstRun, shouldLeaveSetup } from "./firstRun";
import { readPendingLineup } from "./presetLineup";
import { StepFrame } from "./StepFrame";
import { useFirstAdmin } from "./useFirstAdmin";
import { useFirstBotDraft } from "./useFirstBotDraft";
import { useInstallStatus } from "./useInstallStatus";
import { useOpenSetupChat } from "./useOpenSetupChat";
import { useSetupConnections } from "./useSetupConnections";
import { useSetupLineup } from "./useSetupLineup";
import { useHoldBack, useSetupSteps } from "./useSetupSteps";
import { readPurpose } from "./TeamPanel";
import { COMPANION_STEP, firstJobStep, MAIN_STEPS, STEPS, type StepName, type WizardStep } from "./wizardSteps";
import { BOT_MODE_STORAGE_KEY, clearWizardStorage, PENDING_BOT_STORAGE_KEY } from "./wizardStorage";

function Waiting({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex min-h-28 items-center gap-3 text-reading text-white/75">
      <Loader2 className="h-5 w-5 shrink-0 animate-spin text-cyan-200 motion-reduce:animate-none" aria-hidden="true" /> {children}
    </p>
  );
}

function Retry({ onRetry, children }: { onRetry: () => void; children: ReactNode }) {
  return (
    <div className="space-y-3">
      <Notice tone="error">{children}</Notice>
      <button type="button" onClick={onRetry} className={SECONDARY}>Try again</button>
    </div>
  );
}

export default function SetupPage() {
  const [pendingLineup] = useState(() => readPendingLineup(window.localStorage));
  const { step: mainStep, goToStep, leaveSetup, leaving } = useSetupSteps(pendingLineup ? "first-job" : null);
  const openSetupChat = useOpenSetupChat(clearWizardStorage, leaveSetup);
  const [botMode, setBotMode] = useState<BotMode>(() =>
    !pendingLineup && ((window.localStorage.getItem(PENDING_BOT_STORAGE_KEY) && readPurpose(window.localStorage) !== "companion") ||
      window.localStorage.getItem(BOT_MODE_STORAGE_KEY) === "custom") ? "custom" : "presets");
  // An attempt that may have saved the companion: trying again must reach it.
  const [companionPending] = useState(() => botMode === "presets" && !!window.localStorage.getItem(PENDING_BOT_STORAGE_KEY));
  const [firstJob, setFirstJob] = useState<FirstJobDraft>(() =>
    pendingLineup?.firstJob ? cleanFirstJob(pendingLineup.firstJob) : readFirstJob(window.localStorage));
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [agentCreated, setAgentCreated] = useState(false);
  const [awayNext, setAwayNext] = useState(false);

  const admin = useFirstAdmin();
  const { adminReady, installChecked, knownUserCount, knownBotCount } = admin;
  // Asked once, on an install without a bot; a half-made lineup or companion remembers it was one.
  const newInstall = knownBotCount === 0 || !!pendingLineup?.firstJob || companionPending;
  const stepName: StepName = knownUserCount === 0 && !adminReady ? "account" : mainStep;
  const steps: StepName[] = knownUserCount === 0 ? ["account", ...MAIN_STEPS] : [...MAIN_STEPS];
  const isLast = stepName === "first-job";
  const pastConnect = stepName === "bots" || stepName === "backup-key" || isLast;

  const { draft, setDraft, idPending } = useFirstBotDraft();
  const install = useInstallStatus(pastConnect);
  const { voice, runtime, runtimeReady } = install;
  // Speech was installed: the bot Setup opens speaks its replies (TASK-3012).
  const speak = voice !== null && voice.mode !== "off";
  const openBot = (slug: string, start: boolean) => openSetupChat(slug, { speak, start, away: awayNext });
  const connections = useSetupConnections({ adminReady, mainStep, draft, setDraft });
  const { seeded, seedError, connection, answer, testing, deciding, modelIssue } = connections;
  const backupKey = useBackupKey(adminReady && pastConnect);
  const keyNeeded = useRef(false);
  const lineup = useSetupLineup({ pendingLineup, pastConnect, seeded, teamModels: connections.teamModels, openBot, onKeyNeeded: () => { keyNeeded.current = true; } });
  const { lineupPending, lineupApplying, starterName } = lineup;
  useHoldBack((finalizing || lineupApplying) && !leaving);
  const companion = useCompanion();
  // Someone to talk to: one bot of their own, with no lineup, role or first job.
  const meeting = newInstall && botMode === "presets" && lineup.purpose === "companion" && !lineupPending;
  const topicCheck = useTopicCheck((isLast && newInstall && !meeting && firstJob.topic) || "");

  // The bot the person will talk to.
  const contactName = meeting ? companion.draft.name.trim() || null : (botMode === "custom" ? draft.name.trim() : starterName) || null;
  const stepInfo = (name: StepName): WizardStep => name === "first-job" && meeting ? COMPANION_STEP
    : name === "first-job" && newInstall ? firstJobStep(contactName)
    : name === "bots" && meeting ? { ...STEPS.bots, description: "Someone to talk to, who remembers you. You’ll choose a name and a look in the last step." }
    : name === "bots" && newInstall && botMode === "presets"
      ? { ...STEPS.bots, description: "Start with a companion, one helper, or a team." }
      : STEPS[name];
  const step = stepInfo(stepName);
  const position = steps.indexOf(stepName);
  const moveStep = (delta: 1 | -1) =>
    goToStep(MAIN_STEPS[Math.min(MAIN_STEPS.length - 1, Math.max(0, MAIN_STEPS.indexOf(mainStep) + delta))]);

  useEffect(() => {
    window.localStorage.setItem(FIRST_JOB_STORAGE_KEY, JSON.stringify(firstJob));
  }, [firstJob]);

  // The server made no bot without the recovery file. Not before creating has ended: Back is held until then.
  useEffect(() => {
    if (!keyNeeded.current || finalizing || lineupApplying) return;
    keyNeeded.current = false;
    void backupKey.refetch();
    goToStep("backup-key");
  }, [finalizing, lineupApplying, backupKey, goToStep]);

  function chooseBotMode(mode: BotMode) {
    setBotMode(mode);
    setFinalizeError(null);
    window.localStorage.setItem(BOT_MODE_STORAGE_KEY, mode);
  }

  function changeConnection(next: ReadyConnection | null) {
    connections.changeConnection(next);
    if (next) lineup.replanLineup();
  }

  function customBotIssue(): string | null {
    if (!draft.name.trim()) return "Give the bot a name.";
    if (modelIssue) return modelIssue;
    if (draft.endpointId === null) return "Choose a model for your bot.";
    if (!isNewBotSlug(draft.slug)) return `Change the bot ID under Advanced. ${NEW_BOT_SLUG_RULE}`;
    return null;
  }

  // "" stops Continue without a reason on screen: something is still loading, or a warning already asks.
  const stepBlocker: string | null = (() => {
    if (stepName === "connect") {
      // An install with bots already runs on something, whatever was tested here.
      if (connection || ((knownBotCount ?? 0) > 0 && connections.routes?.some(setupRouteReady))) return null;
      return !seeded || testing || deciding ? "" : answer ? "Connect it to go on." : "Pick one to go on.";
    }
    if (stepName === "backup-key") return backupKeyBlocker(backupKey.data);
    if (isLast && meeting) {
      if (!companion.draft.name.trim()) return "Enter a name to start chatting.";
      if (connection === null) return "Go back and connect a model.";
      if (!connection || companion.idPending) return "";
    }
    // Only an agent needs the bot service, and the server says so if this companion is one.
    if (isLast && !meeting && !runtimeReady) {
      return runtime ? "The bot service isn't answering yet." : "Checking the bot service…";
    }
    if (pastConnect && !lineupPending && !meeting) {
      const issue = botMode === "presets" ? lineup.lineupIssue() : customBotIssue();
      if (issue) return issue;
      if (botMode === "custom" && idPending) return "";
    }
    if (isLast && !lineupPending) {
      const issue = !backupKey.data && backupKey.isError ? "The recovery file couldn’t be checked. Go back a step." : backupKeyBlocker(backupKey.data);
      if (issue !== null) return issue;
    }
    if (isLast && newInstall && !meeting && !lineupPending && !chosenFirstJob(firstJob)) return FIRST_JOB_BLOCKER;
    if (topicCheck.refused) return topicCheck.refused;
    return null;
  })();

  async function recheckModel() {
    const issue = await connections.recheckModel();
    setFinalizeError(issue);
    return issue;
  }

  /** Creates the one custom bot. */
  async function createCustomBot(job: FirstJob | null) {
    const issue = await recheckModel();
    if (issue) throw new Error(issue);
    // Nothing typed makes a general helper, on the server's own prompt.
    const systemPrompt = draft.systemPrompt.trim() ? draft.systemPrompt : (await getFirstBotDefaults()).default_system_prompt;
    await createBot({
      endpointId: draft.endpointId,
      slug: draft.slug.trim().toLowerCase(),
      name: draft.name,
      description: draft.description,
      systemPrompt,
      avatar: draft.avatar,
      color: draft.color,
      ...(job ? { firstJob: job } : {}),
    });
  }

  /** Creates that bot, picking up an attempt that may already have saved it, and opens it. `look`: the avatar a companion wears. */
  async function createBot(input: Omit<FirstBotInput, "voiceEnabled">, look?: string) {
    const { slug } = input;
    const pendingSlug = window.localStorage.getItem(PENDING_BOT_STORAGE_KEY);
    // Record in-flight work before the POST, including a tab reload while
    // the response is pending. Do not treat this attempt as its own replay.
    window.localStorage.setItem(PENDING_BOT_STORAGE_KEY, slug);
    try {
      await createOrResumeFirstBot({
        ...input,
        // Records what the installer set up; the wizard can't change it.
        voiceEnabled: speak,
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
    emitAppEvent("app:bots-updated");
    if (shouldLeaveSetup(await detectFirstRun())) await openSetupChat(slug, { speak, start: !!input.firstJob, away: awayNext, look });
  }

  async function finalize() {
    setFinalizing(true);
    setFinalizeError(null);
    try {
      const adminStatus = await detectFirstRun();
      if (!adminStatus.snapshot.userCount) {
        throw new Error("Could not confirm an administrator. Save the first administrator before creating a bot.");
      }
      // The first look at this install failed, so the first job hasn't been offered yet.
      if (!newInstall && adminStatus.snapshot.botCount === 0) {
        admin.setKnownBotCount(0);
        return;
      }
      const job = newInstall ? chosenFirstJob(firstJob) : null;
      if (meeting) await createBot(companionInput(companion.draft, companion.slug, connection?.endpoint_id ?? null), companion.draft.look);
      else if (botMode === "presets") await lineup.createLineup(job);
      else await createCustomBot(job);
    } catch (error) {
      if (error instanceof SetupRequestError && error.code === BACKUP_KEY_NOT_SAVED) {
        keyNeeded.current = true;
        return;
      }
      const message = error instanceof Error ? error.message : "First bot setup failed";
      if (message.startsWith("Agent runtime not ready")) install.recheckRuntime();
      setFinalizeError(meeting && message.startsWith("Agent runtime not ready") ? "BawtHub is still getting ready. Try again in a minute." : message);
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
            <h1 className="truncate text-subtitle font-semibold text-white/90 sm:text-heading">Set up BawtHub</h1>
          </div>
        </header>

        <div className="grid flex-1 grid-rows-[auto_1fr] gap-5 lg:grid-cols-[15rem_minmax(0,1fr)] lg:grid-rows-1 lg:gap-8">
          <aside aria-label="Setup progress" className="rounded-2xl border border-white/10 bg-slate-950/55 p-3 lg:self-start lg:p-4">
            <div className="mb-3 lg:mb-4">
              <div className="mb-2 flex items-center justify-between text-body">
                <span className="font-medium text-white/80">Step {position + 1} of {steps.length}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
                <div className="h-full rounded-full bg-cyan-300 transition-transform duration-200 motion-reduce:transition-none" style={{ transform: `translateX(${((position + 1) / steps.length) * 100 - 100}%)` }} />
              </div>
            </div>

            <ol className="grid auto-cols-fr grid-flow-col gap-1 lg:auto-cols-auto lg:grid-flow-row" aria-label="Wizard steps">
              {steps.map((name, index) => {
                const label = stepInfo(name).shortTitle;
                const complete = index < position;
                const current = index === position;
                return (
                  <li key={name} aria-current={current ? "step" : undefined} className="min-w-0">
                    <div className={`flex min-h-11 items-center justify-center flex-col gap-1 rounded-xl border px-1 py-1.5 text-body sm:flex-row sm:gap-2 sm:px-2 lg:justify-start lg:gap-3 lg:px-3 ${current ? "border-cyan-300/30 bg-cyan-300/10 text-white/90" : "border-transparent text-white/50"}`}>
                      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${complete ? "bg-emerald-300/15 text-emerald-200" : current ? "bg-cyan-300/15 text-cyan-200" : "bg-white/5"}`}>
                        {complete ? <Check className="h-4 w-4" /> : index + 1}
                      </span>
                      <span className="whitespace-nowrap">{label}</span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </aside>

          <section className="flex min-w-0 flex-col rounded-2xl border border-white/10 bg-slate-950/70 p-5 shadow-2xl shadow-slate-950/40 sm:p-8">
            {!installChecked ? (
              <Waiting>Checking this install…</Waiting>
            ) : !adminReady && knownUserCount === null ? (
              <Retry onRetry={admin.recheckInstall}>
                BawtHub didn’t answer, so setup can’t tell what’s already here. It may still be starting.
              </Retry>
            ) : stepName === "connect" ? (
              seeded && connection !== undefined ? (
                <ConnectStep answer={answer} onAnswer={connections.setAnswer} connection={connection} onConnection={changeConnection} testing={testing} onTesting={connections.setTesting} onDeciding={connections.setDeciding} />
              ) : seedError ? (
                <Retry onRetry={connections.retryPrepare}>
                  Setup couldn’t get ready: {seedError}
                </Retry>
              ) : <Waiting>Getting ready…</Waiting>
            ) : (
              <StepFrame eyebrow={step.shortTitle} title={step.title} description={step.description} icon={step.icon}>
                {stepName === "account" ? (
                  <AccountStep admin={admin} />
                ) : stepName === "bots" ? (
                  <BotsStep botMode={botMode} onBotMode={chooseBotMode} newInstall={newInstall} locked={lineupPending || agentCreated || finalizing} finalizing={finalizing}
                    connections={connections} lineup={lineup} draft={draft} setDraft={setDraft} runtime={runtime}
                    onFixConnection={() => goToStep("connect")} onRecheck={() => void recheckModel()} />
                ) : stepName === "backup-key" ? (
                  <BackupKeyStep backupKey={backupKey} />
                ) : meeting ? (
                  <CompanionStep draft={companion.draft} onChange={companion.setDraft} disabled={finalizing || agentCreated} error={finalizeError} />
                ) : (
                  <FinishStep botMode={botMode} contactName={contactName} newInstall={newInstall} adminReady={adminReady}
                    connections={connections} lineup={lineup} install={install} draft={draft}
                    firstJob={firstJob} onFirstJob={setFirstJob} topicCheck={topicCheck}
                    finalizing={finalizing} finalizeError={finalizeError} agentCreated={agentCreated}
                    awayNext={awayNext} onAwayNext={setAwayNext}
                    onEditBots={() => goToStep("bots")} onRecheck={() => void recheckModel()}
                    onOpenBot={(slug) => void openBot(slug, newInstall)} />
                )}
              </StepFrame>
            )}

            {installChecked && adminReady && <div className="mt-8 flex flex-col-reverse gap-3 border-t border-white/10 pt-5 sm:flex-row sm:items-center sm:justify-between">
              {stepName !== "connect" && <button
                type="button"
                onClick={() => moveStep(-1)}
                disabled={finalizing || lineupApplying}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border btn-raised px-5 text-reading font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-5 w-5" />
                Back
              </button>}
              <div className="flex flex-col items-stretch gap-2 sm:ml-auto sm:items-end">
                {stepBlocker && <span className="text-body text-amber-100/80">{stepBlocker}</span>}
                <button
                  type="button"
                  onClick={() => {
                    if (isLast) void finalize();
                    else moveStep(1);
                  }}
                  disabled={finalizing || lineupApplying || stepBlocker !== null || (isLast && (lineupPending || agentCreated))}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-cyan-300 px-5 text-reading font-semibold text-slate-950 transition-colors hover:bg-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-100 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {finalizing ? (
                    <>
                      <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" />
                      {meeting ? "Saying hello…" : "Creating bot…"}
                    </>
                  ) : (
                    <>
                      {isLast ? (agentCreated ? "Bot created" : meeting ? "Start chatting" : "Finish setup") : "Continue"}
                      {!isLast && <ChevronRight className="h-5 w-5" />}
                    </>
                  )}
                </button>
              </div>
            </div>}
          </section>
        </div>
      </div>
    </main>
  );
}
