import { SecretField } from "@/lib/ui/SecretField";
import { ExternalLink, Copy, Loader2 } from "lucide-react";
import { useState, type ChangeEvent, type ReactNode } from "react";

import BrowserOauthFlow from "@/app/providers/BrowserOauthFlow";
import { useCliLogin, useDeviceLogin } from "@/app/providers/useProviderLogin";
import { providersApi } from "@/app/providers/useProviders";
import { PRIMARY, SECONDARY } from "@/app/start/styles";
import { copyToClipboard } from "@/lib/clipboard";
import { AddModelDialog } from "@/app/models/AddModelDialog";
import { jobsThrough } from "@/app/start/installRows";
import { JobModelPicker } from "@/app/tools/JobModelPicker";
import { refreshJobModel, useJobModel } from "@/app/tools/jobModel";
import { useQueryClient } from "@tanstack/react-query";
import { Notice } from "@/lib/ui";
import { CopyLine } from "@/lib/ui/CopyLine";
import {
  addressProblem, COST, localServers, OPENROUTER_KEYS_URL, OPENROUTER_URL, providerForKey, REFUSED_CODE, saveKeyProblem, UNMARKED_KEYS,
  type Problem,
} from "./connectOptions";

const FIELD = "min-h-11 w-full min-w-0 rounded-xl border border-white/15 bg-slate-950/70 px-4 text-reading text-white/90 outline-none placeholder:text-white/30 focus-visible:border-cyan-300/60";
const FIELD_ROW = "flex max-w-xl flex-col gap-2 sm:flex-row";
const NOTE = "text-caption leading-5 text-white/55";

export function ProblemBox({ problem, onUseAnyway }: { problem: Problem; onUseAnyway?: (modelId: string) => void }) {
  const [first, ...rest] = problem.help.split("\n\n");
  return (
    <Notice data-setup-problem tone={problem.useAnyway ? "warning" : "error"} live
      action={problem.useAnyway && onUseAnyway && (
        <button type="button" onClick={() => onUseAnyway(problem.useAnyway!)} className={SECONDARY}>Use it anyway</button>
      )}>
      <p><b className={`font-medium ${problem.useAnyway ? "text-amber-50" : "text-red-50"}`}>{problem.title}</b> {first}</p>
      {rest.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
      {problem.command && <CopyLine command={problem.command} />}
      {problem.linuxStep && (
        <details>
          <summary className="min-h-11 cursor-pointer content-center rounded-md font-medium text-red-50 focus-visible:outline-2 focus-visible:outline-cyan-300">Still can’t connect? Linux instructions</summary>
          <div className="space-y-1.5">
            <p>{problem.linuxStep.about}</p>
            <CopyLine command={problem.linuxStep.command} />
          </div>
        </details>
      )}
    </Notice>
  );
}

function Steps({ children }: { children: ReactNode[] }) {
  return (
    <ol className="space-y-5">
      {children.map((child, index) => (
        <li key={index} className="flex gap-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cyan-300/15 text-body text-cyan-200">{index + 1}</span>
          <div className="min-w-0 flex-1 space-y-2 pt-0.5 text-body leading-6 text-white/80">{child}</div>
        </li>
      ))}
    </ol>
  );
}

function Waiting({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 text-white/60">
      <Loader2 className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" /> {children}
    </p>
  );
}

/** A box with its Connect button. Enter connects too. */
function ConnectField({ id, value, onChange, onConnect, busy, disabled, secret = false, placeholder, action = "Connect" }: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onConnect: () => void;
  busy: boolean;
  disabled?: boolean;
  secret?: boolean;
  placeholder?: string;
  action?: string;
}) {
  const blocked = busy || disabled || !value.trim();
  const box = {
    id, placeholder, value, disabled: busy, className: FIELD,
    onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
  };
  return (
    <form className={FIELD_ROW} onSubmit={(event) => { event.preventDefault(); if (!blocked) onConnect(); }}>
      {secret ? <SecretField {...box} /> : <input {...box} type="text" autoComplete="off" spellCheck={false} />}
      <button type="submit" disabled={blocked} className={PRIMARY}>{busy ? "Checking…" : action}</button>
    </form>
  );
}

/** What every panel gets: who to tell once an account is connected, and why the last test failed. */
interface PanelProps {
  onConnected: (provider: string) => void;
  problem: Problem | null;
}

/** Runs a sign-in, and starts a fresh one when it has to begin again. */
function useRestart() {
  const [attempt, setAttempt] = useState(0);
  return { key: attempt, onRestart: () => setAttempt((count) => count + 1) };
}

export function ClaudePanel(props: PanelProps) {
  const { key, onRestart } = useRestart();
  return <ClaudeSignIn key={key} {...props} onRestart={onRestart} />;
}

function ClaudeSignIn({ onConnected, problem, onRestart }: PanelProps & { onRestart: () => void }) {
  const { phase, url, code, setCode, error, startFailed, complete } = useCliLogin("claude", () => onConnected("claude"));
  const shown = error ? REFUSED_CODE : problem;
  if (startFailed) {
    return (
      <div className="space-y-3">
        <ProblemBox problem={{ title: "The Claude sign-in couldn’t start.", help: "Wait a minute, then try again." }} />
        <button type="button" onClick={onRestart} className={PRIMARY}>Try again</button>
      </div>
    );
  }
  return (
    <Steps>
      {[
        <div key="open" className="space-y-2">
          <p>Open the Claude sign-in page and choose Authorize.</p>
          {url ? (
            <a href={url} target="_blank" rel="noreferrer" className={PRIMARY}>
              Open Claude sign-in <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          ) : <Waiting>Getting the sign-in page ready…</Waiting>}
        </div>,
        <div key="code" className="space-y-2">
          <label htmlFor="setup-claude-code" className="block font-medium text-white/85">Claude then shows you a code. Paste it here.</label>
          <ConnectField id="setup-claude-code" value={code} onChange={setCode} placeholder="Paste the code"
            busy={phase === "completing"} disabled={!url} onConnect={() => void complete({ restart: true })} />
          {shown && <ProblemBox problem={shown} />}
        </div>,
      ]}
    </Steps>
  );
}

export function ChatGptPanel(props: PanelProps) {
  const { key, onRestart } = useRestart();
  return <ChatGptSignIn key={key} {...props} onRestart={onRestart} />;
}

function ChatGptSignIn({ onConnected, problem, onRestart }: PanelProps & { onRestart: () => void }) {
  const { userCode, url, status, error } = useDeviceLogin("codex", () => onConnected("codex"));
  const [copied, setCopied] = useState(false);
  const [opened, setOpened] = useState(false);
  if (status === "error") {
    return (
      <div className="space-y-3">
        <ProblemBox problem={/expired/i.test(error ?? "")
          ? { title: "That code has expired.", help: "Get a new one and try again." }
          : { title: "The ChatGPT sign-in didn’t work.", help: "Get a new code and try again." }} />
        <button type="button" onClick={onRestart} className={PRIMARY}>Get a new code</button>
      </div>
    );
  }
  if (!userCode || !url) return <Waiting>Getting your code…</Waiting>;
  return (
    <div className="space-y-5">
      {problem && <ProblemBox problem={problem} />}
      <Steps>
        {[
          <div key="copy" className="space-y-2">
            <p>Copy this code.</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="inline-flex min-h-11 items-center rounded-xl border border-white/15 bg-white/5 px-4 font-mono text-title tracking-[0.15em] text-white/95">{userCode}</code>
              <button type="button" className={SECONDARY} onClick={() => {
                void copyToClipboard(userCode).then((ok) => {
                  if (!ok) return;
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                });
              }}>
                <Copy className="h-4 w-4" aria-hidden="true" /><span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
              </button>
            </div>
          </div>,
          <div key="open" className="space-y-2">
            <p>Open the ChatGPT sign-in page, paste the code and approve.</p>
            <a href={url} target="_blank" rel="noreferrer" onClick={() => setOpened(true)} className={PRIMARY}>
              Open ChatGPT sign-in <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>,
          <div key="wait" className="space-y-2">
            <p>Come back here. This page moves on by itself.</p>
            {opened && <Waiting>Waiting for you to approve in ChatGPT…</Waiting>}
          </div>,
        ]}
      </Steps>
    </div>
  );
}

/** ChatGPT's second way in: the shared browser sign-in, as the account cards use it. */
export function ChatGptAppPanel({ onConnected, onCancel, problem }: PanelProps & { onCancel: () => void }) {
  return (
    <div className="max-w-xl space-y-4">
      {problem && <ProblemBox problem={problem} />}
      <BrowserOauthFlow providerId="chatgpt-app" providerLabel="ChatGPT" onDone={() => onConnected("chatgpt-app")} onCancel={onCancel} />
    </div>
  );
}

/** Saves a key for the company it belongs to. The box keeps the key, so a failed test can simply be repeated. */
function useKey({ onConnected, problem }: PanelProps) {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveProblem, setSaveProblem] = useState<Problem | null>(null);
  const connect = async (provider: string) => {
    setSaving(true);
    setSaveProblem(null);
    try {
      await providersApi.setApiKey(provider, key.trim());
      onConnected(provider);
    } catch (error) {
      setSaveProblem(saveKeyProblem(provider, error instanceof Error ? error.message : ""));
    } finally {
      setSaving(false);
    }
  };
  return { key, setKey, saving, connect, shown: saving ? null : saveProblem ?? problem };
}

export function KeyPanel({ provider, help, ...props }: PanelProps & {
  /** The company, when the person picked it by name. */
  provider?: string;
  /** How to get this kind of key, from the connection itself. */
  help?: string;
}) {
  const { key, setKey, saving, connect, shown } = useKey(props);
  const [company, setCompany] = useState("");
  const known = providerForKey(key) ?? provider ?? null;
  const ask = !known && key.trim().length > 5;
  return (
    <div className="max-w-xl space-y-3 text-body">
      {help && <p className="leading-6 text-white/65">{help}</p>}
      <label htmlFor="setup-key" className="block font-medium text-white/85">Your key</label>
      <ConnectField id="setup-key" secret value={key} onChange={setKey} placeholder="sk-…" busy={saving}
        disabled={!known && !company} onConnect={() => void connect(known ?? company)} />
      {shown && <ProblemBox problem={shown} />}
      {ask && (
        <div className="space-y-2">
          <label htmlFor="setup-key-company" className="block font-medium text-white/85">Which website did you get it from?</label>
          <select id="setup-key-company" value={company} onChange={(event) => setCompany(event.target.value)} className={FIELD}>
            <option value="">Choose one</option>
            {UNMARKED_KEYS.map((row) => <option key={row.provider} value={row.provider}>{row.label}</option>)}
          </select>
          <p className={NOTE}>Somewhere else? Press Change answer and look under More ways to connect.</p>
        </div>
      )}
      <p className={NOTE}>Saved on this computer. It’s only sent to the company it belongs to.</p>
    </div>
  );
}

/** The easiest start for someone with nothing: one OpenRouter account. */
export function StartPanel(props: PanelProps) {
  const { key, setKey, saving, connect, shown } = useKey(props);
  return (
    <div className="space-y-5">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <aside className="w-full max-w-xl self-start rounded-lg border border-white/10 bg-white/[0.025] p-4 text-body lg:order-last">
          <h4 className="font-medium text-white/85">What it costs</h4>
          <dl className="mt-3 space-y-2 text-white/65">
            <div className="flex justify-between gap-4"><dt>Credit to start</dt><dd className="tabular-nums text-white/85">{COST.credit}</dd></div>
            <div className="flex justify-between gap-4"><dt>OpenRouter’s card fee</dt><dd className="tabular-nums text-white/85">{COST.fee}</dd></div>
            <div className="flex justify-between gap-4 border-t border-white/10 pt-2 font-medium text-white/90"><dt>You pay once</dt><dd className="tabular-nums">{COST.total}</dd></div>
          </dl>
          <p className="mt-3 leading-6 text-white/60">Before tax. No monthly plan. In our test, each reply on the model we pick cost a cent or less. When the credit runs out, your bots stop until you add more.</p>
        </aside>
        <Steps>
          {[
            <div key="account" className="space-y-2">
              <p>Make an account and add {COST.topUp} of credit.</p>
              <a href={OPENROUTER_URL} target="_blank" rel="noreferrer" className={PRIMARY}>
                Open OpenRouter <ExternalLink className="h-4 w-4" aria-hidden="true" />
              </a>
            </div>,
            <p key="key">
              On its <a href={OPENROUTER_KEYS_URL} target="_blank" rel="noreferrer" className="text-cyan-200 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-cyan-300">Keys page</a>, create a key and copy it. It starts with <code className="font-mono text-white/90">sk-or-</code>.
            </p>,
            <div key="paste" className="space-y-2">
              <label htmlFor="setup-start-key" className="block font-medium text-white/85">Paste the key here.</label>
              <ConnectField id="setup-start-key" secret value={key} onChange={setKey} placeholder="sk-or-…" busy={saving}
                onConnect={() => void connect(providerForKey(key) ?? "openrouter")} />
              {shown && <ProblemBox problem={shown} />}
            </div>,
          ]}
        </Steps>
      </div>
      <p className="border-t border-white/10 pt-3 text-body leading-6 text-white/60">
        Rather pay the same amount every month? A Claude or ChatGPT plan is about {COST.plan} a month. Sign up on their site, then come back and choose it here.
      </p>
    </div>
  );
}

export function LocalPanel({ provider, address, onConnected, problem, onUseAnyway }: PanelProps & {
  /** Connects a model that setup warned is slow or very small. */
  onUseAnyway: (modelId: string) => void;
  provider?: string;
  /** Where this server normally runs, as the install sees it. */
  address: string;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveProblem, setSaveProblem] = useState<Problem | null>(null);
  // What went wrong was about the address before the edit, and so was its command.
  const [edited, setEdited] = useState(false);
  const value = typed ?? address;
  const connect = async () => {
    setSaving(true);
    setEdited(false);
    setSaveProblem(null);
    // One address box for both servers: whichever kind answers there is the one.
    const failures: string[] = [];
    for (const kind of provider ? [provider] : localServers(value)) {
      try {
        await providersApi.setEndpoint(kind, value.trim());
        setSaving(false);
        onConnected(kind);
        return;
      } catch (error) {
        failures.push(error instanceof Error ? error.message : "Try again in a minute.");
      }
    }
    setSaving(false);
    setSaveProblem(addressProblem(failures));
  };
  const shown = saving || edited ? null : saveProblem ?? problem;
  return (
    <div className="max-w-xl space-y-3 text-body">
      <label htmlFor="setup-address" className="block font-medium text-white/85">Address</label>
      <ConnectField id="setup-address" value={value} onChange={(next) => { setTyped(next); setEdited(true); }} busy={saving} onConnect={() => void connect()} />
      {shown && <ProblemBox problem={shown} onUseAnyway={onUseAnyway} />}
      <p className={NOTE}>{provider === "llama-server"
        ? "The address your llama.cpp server listens on."
        : "This is where Ollama normally runs. Change it only if you moved yours."}</p>
    </div>
  );
}

/**
 * Which model does titles, summaries and memory search, and how to change it.
 * Plans run chat only, so without one these jobs can get a key of their own.
 */
export function SmallJobsCard({ text, expected }: {
  /** Said while no model does these jobs. */
  text: string;
  /** The server found a model for them, so an empty setting is one not read yet. */
  expected: boolean;
}) {
  const queryClient = useQueryClient();
  const jobs = useJobModel();
  const [changing, setChanging] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const add = async () => {
    setSaving(true);
    setProblem(null);
    try {
      const { background_model } = await providersApi.setApiKey("openrouter", key.trim());
      await refreshJobModel(queryClient);
      setKey("");
      setOpen(false);
      setOutcome(background_model ? "On, using your OpenRouter key."
        : "The key is saved, but it offers no model for these jobs yet. You can pick one later in Settings.");
    } catch (error) {
      setProblem(saveKeyProblem("openrouter", error instanceof Error ? error.message : ""));
    } finally {
      setSaving(false);
    }
  };
  const change = async (endpoint: Parameters<typeof jobs.save>[0]) => {
    setChanging(false);
    setProblem(null);
    try {
      await jobs.save(endpoint);
    } catch {
      setProblem({ title: "That model wasn’t saved.", help: "Nothing changed. Try again in a minute." });
    }
  };
  const model = jobs.endpoint;
  const checking = !model && expected && (jobs.state === "loading" || jobs.checking);
  const status = model ? `On. ${model.display_name} does these jobs, ${jobsThrough(model)}.`
    : checking ? "Checking…" : outcome ?? (expected && jobs.state === "failed" ? "On." : text);
  return (
    <section className="rounded-lg border border-white/10 bg-white/[0.025] p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 basis-full sm:flex-1 sm:basis-72">
          <p className="text-body font-medium text-white/85">{model || checking ? "Background jobs" : "Optional"}: chat titles, summaries and memory search</p>
          <p role="status" className="mt-0.5 text-body leading-6 text-white/60">{status}</p>
        </div>
        {model ? (
          <button type="button" aria-haspopup="dialog" disabled={jobs.saving} onClick={() => setChanging(true)} className={SECONDARY}>Change</button>
        ) : status === text && (
          <button type="button" aria-expanded={open} disabled={saving} onClick={() => setOpen(!open)} className={SECONDARY}>
            {open ? "Not now" : "Add one now"}
          </button>
        )}
      </div>
      {model && problem && <div className="mt-4"><ProblemBox problem={problem} /></div>}
      {changing && <JobModelPicker jobs={jobs} onClose={() => setChanging(false)} onChange={(endpoint) => void change(endpoint)}
        onAddModel={() => { setChanging(false); setBrowsing(true); }} />}
      <AddModelDialog open={browsing} onClose={() => setBrowsing(false)} suggestedHarness="background"
        suggestedAccessKey={model?.access_path_key} requireUsableRoute targetLabel="background jobs"
        onAdded={async (alias, _endpoint, { access }) => {
          await refreshJobModel(queryClient);
          await change({ model_key: alias, access_path_key: access.key });
        }} />
      {open && !model && (
        <div className="mt-4 max-w-xl space-y-3 border-t border-white/10 pt-4 text-body">
          <p className="leading-6 text-white/65">
            An OpenRouter key works. It needs {COST.topUp} of credit, and these small jobs use very little of it.{" "}
            <a href={OPENROUTER_KEYS_URL} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1 text-body text-cyan-200 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300">
              Open OpenRouter <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          </p>
          <label htmlFor="setup-small-key" className="block font-medium text-white/85">OpenRouter key</label>
          <ConnectField id="setup-small-key" secret value={key} onChange={setKey} placeholder="sk-or-…" busy={saving} action="Add key" onConnect={() => void add()} />
          {problem && <ProblemBox problem={{ ...problem, help: problem.help.replace("press Connect", "press Add key") }} />}
        </div>
      )}
    </section>
  );
}
