import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronRight, KeyRound, Loader2 } from "lucide-react";
import { useRef, useState } from "react";

import { readPendingBrowserLogin } from "@/app/providers/browserOauthPending";
import { useProviders } from "@/app/providers/useProviders";
import { PRIMARY, SECONDARY } from "@/app/start/styles";
import { randomUuid } from "@/lib/randomUuid";
import { AddModelDialog } from "@/app/models/AddModelDialog";
import { RadioGroup } from "@/lib/ui/RadioGroup";
import { busyClick } from "@/lib/pressFeedback";
import { TENANT_AGENT_BACKEND } from "./api";
import { ChatGptAppPanel, ChatGptPanel, ClaudePanel, KeyPanel, LocalPanel, ProblemBox, SmallJobsCard, StartPanel } from "./ConnectPanels";
import {
  ANSWERS, checkProblem, connectionName, haveFor, MORE, seeAllLabel, smallJobsText, waitingText,
  type Answer, type PanelKind, type Problem,
} from "./connectOptions";
import { checkConnection, dropCheck, type ConnectionResult, type FailedConnection, type ModelPick, type ReadyConnection } from "./connection";
import { StepFrame } from "./StepFrame";

const LINK = "min-h-11 text-body text-cyan-200 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300";

interface StepHead { title: string; description: string }

const ASK_HEAD: StepHead = {
  title: "Which of these do you already have?",
  description: "Your bots need an AI service to think with. Tell us what you have and we’ll set up the rest.",
};
const TESTING_HEAD: StepHead = { title: "Almost there", description: "Checking that your bots get an answer." };
const CONNECTED_HEAD: StepHead = {
  title: "You’re connected",
  description: "Your bots are ready to think. You can go on, or change what they use.",
};
const PANEL_HEADS: Record<PanelKind, StepHead> = {
  claude: { title: "Sign in to Claude", description: "Works with Claude Pro and Max. Your bots use the plan you already pay for." },
  chatgpt: { title: "Sign in to ChatGPT", description: "Works with your ChatGPT plan. Your bots use the plan you already pay for." },
  "chatgpt-app": { title: "Sign in to ChatGPT", description: "Works with your ChatGPT plan. Your bots use the plan you already pay for." },
  key: { title: "Paste your key", description: "We can usually tell which company it’s from." },
  local: { title: "Use the model on this computer", description: "Works with Ollama and llama.cpp. Free to use, and nothing you type leaves this computer." },
  none: { title: "The easiest way to start: OpenRouter", description: "One account that can use many AI models. You add a little credit and pay for what you use." },
};

function headFor(answer: Answer): StepHead {
  if (answer.panel === "key" && answer.provider) {
    return { title: `Paste your ${connectionName(answer.provider)} ${answer.provider === "claude-setup-token" ? "token" : "key"}`,
      description: "Your bots use this account." };
  }
  if (answer.provider === "llama-server") {
    return { title: "Use your llama.cpp server", description: "Free to use, and nothing you type leaves your own computers." };
  }
  return PANEL_HEADS[answer.panel];
}

/** A sign-in that was left halfway in this browser comes back open. */
export function unfinishedAnswer(): Answer | null {
  if (!readPendingBrowserLogin("chatgpt-app")) return null;
  const row = MORE[0].rows.find((item) => item.provider === "chatgpt-app")!;
  return { panel: row.panel, provider: row.provider, have: row.label };
}

/** Tests a model; null when the person has changed their mind meanwhile. */
type TestModel = (provider: string, pick?: ModelPick) => Promise<ConnectionResult | null>;

const PLAN_PANELS: PanelKind[] = ["claude", "chatgpt", "chatgpt-app"];

/**
 * Setup's first step (TASK-4077): one question a person can answer, then a
 * connection that has proved itself with a real reply.
 */
export function ConnectStep({ answer, onAnswer, connection, onConnection, testing, onTesting, onDeciding }: {
  answer: Answer | null;
  onAnswer: (next: Answer | null) => void;
  connection: ReadyConnection | null;
  /** Null when the person goes back to change their answer. */
  onConnection: (next: ReadyConnection | null) => void;
  /** A new connection is being tested. */
  testing: boolean;
  onTesting: (testing: boolean) => void;
  /** Setup warned about a slow model and waits for the person to choose. */
  onDeciding: (deciding: boolean) => void;
}) {
  const [failure, setFailure] = useState<FailedConnection | null>(null);
  /** Minutes the slow model being tested was said to need. */
  const [wait, setWait] = useState<number | undefined>();
  /** A refused sign-in needs a new one. */
  const [signIn, setSignIn] = useState(0);
  // Counts answers and tests, so one that finishes late is ignored.
  const current = useRef(0);
  const latestAnswer = useRef(answer);
  /** The working connection behind "Change answer", until another one works. */
  const [kept, setKept] = useState<ReadyConnection | null>(null);
  /** The check the server is running for this page. */
  const running = useRef<string | null>(null);
  /** A check that was given up, until the server confirms it can't change the choice. */
  const abandoned = useRef<string | null>(null);
  const lettingGo = useRef<Promise<void> | null>(null);
  /** What `kept` shows, readable right after a wait. */
  const holds = useRef<ReadyConnection | null>(null);
  const [keepFailed, setKeepFailed] = useState(false);

  const hold = (next: ReadyConnection | null) => {
    holds.current = next;
    setKept(next);
  };

  /** Rejects while the server can't confirm; the next call asks again for the same check. */
  const letGo = async () => {
    const id = abandoned.current;
    if (!id) return;
    lettingGo.current ??= dropCheck(id)
      .then((chosen) => {
        abandoned.current = null;
        // The check may have finished first, so the server says which connection holds.
        hold(chosen);
      })
      .finally(() => { lettingGo.current = null; });
    await lettingGo.current;
  };

  const choose = (next: Answer | null) => {
    current.current += 1;
    latestAnswer.current = next;
    onAnswer(next);
    setFailure(null);
    setKeepFailed(false);
    onTesting(false);
    onDeciding(false);
    if (connection) {
      hold(connection);
      onConnection(null);
    }
    if (running.current) {
      abandoned.current = running.current;
      running.current = null;
      void letGo().catch(() => {});
    }
  };

  const keep = async () => {
    const mine = current.current;
    setKeepFailed(false);
    const confirmed = await letGo().then(() => true, () => false);
    if (mine !== current.current) return;
    if (!confirmed) setKeepFailed(true);
    else if (holds.current) onConnection(holds.current);
  };

  const check: TestModel = async (provider, pick) => {
    const mine = ++current.current;
    const before = connection ?? holds.current;
    const unanswered: FailedConnection = { status: "no_answer", provider_id: provider, detail: null };
    // An unconfirmed check could still outrank this one.
    const clear = await letGo().then(() => true, () => false);
    if (mine !== current.current) return null;
    if (!clear) return unanswered;
    const id = running.current = randomUuid();
    let result: ConnectionResult;
    try {
      result = await checkConnection(id, provider, pick);
    } catch {
      if (mine !== current.current) return null;
      // The reply was lost, but the check may still be running, or have worked.
      running.current = null;
      abandoned.current = id;
      await letGo().catch(() => {});
      const saved = holds.current;
      result = !abandoned.current && saved && saved.endpoint_id !== before?.endpoint_id ? saved : unanswered;
    }
    if (mine !== current.current) return null;
    running.current = null;
    return result;
  };

  const test = async (provider: string, pick?: ModelPick) => {
    setWait(pick && "accept_slow" in pick ? failure?.minutes : undefined);
    onTesting(true);
    onDeciding(false);
    const result = await check(provider, pick);
    if (!result) return;
    onTesting(false);
    if (result.status === "ready") {
      setFailure(null);
      onConnection(result);
      return;
    }
    setFailure(result);
    onDeciding(!!result.can_continue);
    if (result.status === "refused") setSignIn((count) => count + 1);
  };

  const head = testing ? TESTING_HEAD : connection ? CONNECTED_HEAD : answer ? headFor(answer) : ASK_HEAD;
  const frame = { eyebrow: "Connect", icon: KeyRound, iconOnPhones: false, showProblem: !!failure, ...head };
  if (connection) {
    return (
      <StepFrame {...frame}>
        <AnswerBar have={!answer ? haveFor(connection.provider_id) : answer.panel === "none" ? "an API key" : answer.have} onChange={() => choose(null)} />
        <Connected connection={connection} onConnection={onConnection} check={check} />
      </StepFrame>
    );
  }
  return (
    <StepFrame {...frame}>
      {testing && (
        <div role="status" className="flex min-h-28 items-center gap-3 text-reading text-white/80">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-cyan-200 motion-reduce:animate-none" aria-hidden="true" />
          {waitingText("Connected. Sending a test message…", wait)}
        </div>
      )}
      {!testing && answer && <AnswerBar have={answer.have} onChange={() => choose(null)} />}
      {/* Kept in place while testing: a failed test returns to the same key or address. */}
      {answer && (
        <div hidden={testing}>
          <Panel key={`${answer.panel}:${answer.provider ?? ""}`} answer={answer} failure={failure} signIn={signIn} onCancel={() => choose(null)}
            // A sign-in approved after "Change answer" belongs to the answer that was given up.
            onConnected={(provider, pick) => { if (latestAnswer.current === answer) void test(provider, pick); }} />
        </div>
      )}
      {!testing && !answer && kept && (
        <div className="mb-5 flex min-h-11 flex-wrap items-center justify-between gap-x-4 border-b border-white/10 pb-3">
          <p className="text-body text-white/60">Still connected: <b className="font-medium text-white/90">{connectionName(kept.provider_id)}</b></p>
          <button type="button" onClick={(event) => busyClick(event, () => keep())} className={LINK}>Keep it</button>
          {keepFailed && <p role="alert" className="basis-full text-body text-amber-200">Couldn’t reach BawtHub. Press Keep it to try again.</p>}
        </div>
      )}
      {!testing && !answer && <Ask onAnswer={choose} />}
    </StepFrame>
  );
}

function AnswerBar({ have, onChange }: { have: string; onChange: () => void }) {
  return (
    <div className="mb-5 flex min-h-11 flex-wrap items-center justify-between gap-x-4 border-b border-white/10 pb-3">
      <p className="text-body text-white/60">You have: <b className="font-medium text-white/90">{have}</b></p>
      <button type="button" onClick={onChange} className={LINK}>Change answer</button>
    </div>
  );
}

function Ask({ onAnswer }: { onAnswer: (answer: Answer) => void }) {
  const [more, setMore] = useState(false);
  return (
    <>
      <h3 id="setup-have" className="sr-only">What you have</h3>
      <div className="grid gap-2 sm:grid-cols-2" role="group" aria-labelledby="setup-have">
        {ANSWERS.map(({ answer, icon, label, about }) => (
          <button key={answer.panel} type="button" onClick={() => onAnswer(answer)}
            className={`flex min-h-11 flex-col items-start rounded-lg border border-white/15 bg-white/[0.025] px-4 py-3 text-left text-body text-white/75 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-300 ${answer.panel === "none" ? "sm:col-span-2" : ""}`}>
            <span className="flex items-center gap-2 font-medium"><span aria-hidden="true">{icon}</span>{label}</span>
            <span className="mt-1 block text-caption leading-5 text-white/55">{about}</span>
          </button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6">
        <p className="text-body leading-6 text-white/55">Have more than one? Pick either. You can add the other later.</p>
        <button type="button" aria-expanded={more} aria-controls="setup-more" onClick={() => setMore(!more)} className={`inline-flex items-center gap-1 ${LINK}`}>
          More ways to connect <ChevronDown className={`h-4 w-4 transition-transform motion-reduce:transition-none ${more ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
      </div>
      <div id="setup-more" hidden={!more}>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          {MORE.map((group) => (
            <section key={group.title} className="self-start overflow-hidden rounded-lg border border-white/10">
              <h4 className="border-b border-white/10 bg-white/[0.025] px-4 py-2 text-label font-medium text-white/60">{group.title}</h4>
              <ul className="divide-y divide-white/[0.06]">
                {group.rows.map((row) => (
                  <li key={row.provider}>
                    <button type="button" onClick={() => onAnswer({ panel: row.panel, provider: row.provider, have: row.label })}
                      className="flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300">
                      <span className="min-w-0 flex-1">
                        <span className="block text-body font-medium text-white/85">{row.label}</span>
                        <span className="block text-caption leading-5 text-white/55">{row.about}</span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-white/40" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </>
  );
}

function Panel({ answer, signIn, failure, onConnected, onCancel }: {
  answer: Answer;
  signIn: number;
  failure: FailedConnection | null;
  onConnected: (provider: string, pick?: ModelPick) => void;
  onCancel: () => void;
}) {
  const { providers } = useProviders();
  const described = (id: string) => providers?.find((row) => row.id === id);
  const problem: Problem | null = failure && checkProblem(failure);
  const props = { onConnected, problem };
  // Signed in, but the model gave no answer: only the test has to be repeated.
  if (PLAN_PANELS.includes(answer.panel) && failure && problem && failure.status !== "refused") {
    return (
      <div className="space-y-3">
        <ProblemBox problem={problem} />
        <button type="button" onClick={() => onConnected(failure.provider_id)} className={PRIMARY}>Try again</button>
      </div>
    );
  }
  switch (answer.panel) {
    case "claude": return <ClaudePanel key={signIn} {...props} />;
    case "chatgpt": return <ChatGptPanel key={signIn} {...props} />;
    case "chatgpt-app": return <ChatGptAppPanel key={signIn} {...props} onCancel={onCancel} />;
    case "none": return <StartPanel {...props} />;
    case "local": return <LocalPanel {...props} onUseAnyway={(model_id) => failure && onConnected(failure.provider_id, { model_id, accept_slow: true })} provider={answer.provider} address={described(answer.provider ?? "ollama")?.endpoint_default ?? ""} />;
    default: return <KeyPanel {...props} provider={answer.provider} help={answer.provider === "claude-setup-token" ? described(answer.provider)?.credential_help : undefined} />;
  }
}

function Connected({ connection, onConnection, check }: {
  connection: ReadyConnection;
  onConnection: (next: ReadyConnection) => void;
  check: TestModel;
}) {
  const queryClient = useQueryClient();
  const [changing, setChanging] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [trying, setTrying] = useState<{ name: string; minutes?: number } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // The offer stays on screen once a key answers it, to say that it's on.
  const [offersSmallJobs] = useState(!connection.small_jobs);

  const inUse = connection.options.find((option) => option.model_id === connection.model_id);
  const picked = connection.options[0]?.model_id === connection.model_id;

  const change = async (pick: ModelPick, name: string, minutes?: number) => {
    setTrying({ name, minutes });
    setProblem(null);
    const result = await check(connection.provider_id, pick);
    if (!result) return;
    setTrying(null);
    if (result.status === "ready") {
      onConnection(result);
      return;
    }
    if (result.model_id) {
      setProblem(checkProblem(result, inUse?.name ?? "the model you had"));
      return;
    }
    setProblem({ title: `${name} didn’t answer the test message.`,
      help: `${result.status === "no_credit" ? "There isn’t enough credit for it. " : ""}Your bots still use ${inUse?.name ?? "the model you had"}.` });
  };

  return (
    <div className="space-y-4">
      <div role="status" className="flex items-start gap-3 rounded-lg border border-emerald-300/30 bg-emerald-300/[0.07] p-4">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-300/15 text-emerald-200"><Check className="h-5 w-5" aria-hidden="true" /></span>
        <div className="min-w-0">
          <h3 className="text-title font-semibold text-white/95">{connectionName(connection.provider_id)} is connected</h3>
          <p className="mt-0.5 text-body leading-6 text-white/70">We sent it a test message and it answered.</p>
        </div>
      </div>
      <section className="rounded-lg border border-white/10 bg-white/[0.025] p-4">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="min-w-0 basis-full sm:flex-1 sm:basis-72">
            <p className="text-body text-white/60">Your bots will use</p>
            <p className="break-words text-title font-semibold text-white/90">{inUse?.name ?? connection.model_id}</p>
            {inUse && <p className="mt-0.5 text-body leading-6 text-white/60">{picked ? "Picked for you. " : ""}{inUse.reason}</p>}
          </div>
          <button type="button" aria-expanded={changing} onClick={() => setChanging(!changing)} className={SECONDARY}>{changing ? "Close" : "Change"}</button>
        </div>
        {changing && (
          <div className="mt-4 space-y-3 border-t border-white/10 pt-4">
            <RadioGroup cards label="Model" value={connection.model_id} disabled={trying !== null}
              options={connection.options.map((option) => ({ value: option.model_id, label: option.name, description: option.reason }))}
              onChange={(modelId) => {
                if (modelId !== connection.model_id) void change({ model_id: modelId }, connection.options.find((option) => option.model_id === modelId)!.name);
              }} />
            {trying && (
              <p role="status" className="flex items-center gap-2 text-body text-white/70">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" /> {waitingText(`Sending ${trying.name} a test message…`, trying.minutes)}
              </p>
            )}
            {problem && <ProblemBox problem={problem} onUseAnyway={(model_id) => void change({ model_id, accept_slow: true }, model_id, problem.minutes)} />}
            <button type="button" disabled={trying !== null} onClick={() => setBrowsing(true)} className={`${LINK} disabled:opacity-50`}>{seeAllLabel(connection)}</button>
          </div>
        )}
        <AddModelDialog open={browsing} onClose={() => setBrowsing(false)}
          suggestedAgentBackend={TENANT_AGENT_BACKEND} suggestedAccessKey={connection.access_key}
          lockAccess lockedAccessLabel={connectionName(connection.provider_id)} requireUsableRoute targetLabel="your bots"
          onAdded={async (alias, endpoint) => {
            await queryClient.invalidateQueries({ queryKey: ["model-catalog"] });
            void change({ endpoint_id: endpoint.id }, alias);
          }} />
      </section>
      {offersSmallJobs && <SmallJobsCard text={smallJobsText(connection.billing)} />}
    </div>
  );
}
