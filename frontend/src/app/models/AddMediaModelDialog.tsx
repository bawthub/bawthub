"use client";

import clsx from "clsx";
import { Check, ChevronRight, Loader2, Search } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import type { MediaProviderCapabilities } from "@/app/(app)/(dashboard)/studio/_lib/mediaApi";
import { withoutSettingsPath } from "@/app/(app)/(dashboard)/studio/_lib/providerSettings";
import RetryButton from "@/app/(app)/(dashboard)/tasks/_components/RetryButton";
import { notify } from "@/lib/notifications/notify";
import { Notice } from "@/lib/ui/Notice";
import { Switch } from "@/lib/ui/Switch";
import { ADD_CANCEL, ADD_CONFIRM, AddModelShell } from "./AddModelShell";
import {
  isLocalMedia, KIND_WORDS, mediaCompany, mediaModelsApi, mediaVendor, modelWarning, priceText, secondsText,
  type ListedMediaModel, type MediaKind, type MediaModel, type MediaModelTest,
} from "./mediaModels";
import { exactNameFirst } from "./modelNames";
import ProviderIcon from "./ProviderIcon";
import { useMediaProviders } from "./useMediaProviders";

const HEADING = "text-caption font-medium uppercase tracking-[0.14em] text-white/35";

/** Add a picture or video model: a provider, then one its key can use, tested first if its list doesn't say what it makes. */
export function AddMediaModelDialog({ kind, kinds, onClose, onAdded, onSetUp }: {
  kind: MediaKind;
  kinds: ReactNode;
  onClose: () => void;
  onAdded?: (model: MediaModel) => void;
  /** Shows where a provider's key goes, for a page that has it. Without it, the window links to Settings. */
  onSetUp?: (vendor: string) => void;
}) {
  const { data, error: providersError, refetch, isFetching } = useMediaProviders();
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState<"testing" | "saving" | null>(null);
  const providers = data?.providers.filter((item) => item.media_types.includes(kind)) ?? [];
  const ready = providers.filter((item) => item.configured !== false);
  // Nothing to choose between: go straight to its models.
  const provider = providers.find((item) => item.provider === chosen) ?? (ready.length === 1 ? ready[0] : undefined);
  const [picked, setPicked] = useState<ListedMediaModel | null>(null);
  // Kept per model, so looking at another one never costs a second test.
  const [tests, setTests] = useState<Record<string, MediaModelTest>>({});
  const [makeDefault, setMakeDefault] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const words = KIND_WORDS[kind];
  const test = picked ? tests[picked.model_id] : undefined;
  const checked = Boolean(picked && (picked.proven || test?.ok));
  // What a test costs, its answer and the default switch sit under the list; bring them into view.
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (picked) end.current?.scrollIntoView?.({ block: "nearest" }); }, [picked, test]);
  const pick = (model: ListedMediaModel | null) => { setPicked(model); setError(null); };

  async function makeTest(model: ListedMediaModel, from: string) {
    setBusy("testing");
    setError(null);
    try {
      const result = await mediaModelsApi.test({ kind, provider: from, model_id: model.model_id });
      setTests((all) => ({ ...all, [model.model_id]: result }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't make the test picture.");
    } finally {
      setBusy(null);
    }
  }

  async function save(model: ListedMediaModel, from: string) {
    setBusy("saving");
    setError(null);
    try {
      const library = await mediaModelsApi.add({ kind, provider: from, model_id: model.model_id }, makeDefault);
      const added = library.models.find((item) => item.kind === kind && item.provider === from && item.model_id === model.model_id);
      notify.success(`${added?.display_name ?? model.display_name} added${makeDefault ? ` and set as the default for ${words.many}` : ""}.`);
      if (added) onAdded?.(added);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't add the model.");
      setBusy(null);
    }
  }

  return (
    // A test can take a minute. A stray click doesn't lose it, but the buttons still close the window.
    <AddModelShell kinds={kinds} onClose={onClose} busy={busy !== null} closable={busy !== "saving"} error={error} footer={<>
      <button type="button" onClick={onClose} disabled={busy === "saving"} className={ADD_CANCEL}>Cancel</button>
      {picked && provider && !checked
        ? <button type="button" onClick={() => void makeTest(picked, provider.provider)} disabled={busy !== null} className={ADD_CONFIRM}>
          {busy ? "Testing…" : test ? "Try again" : "Make a test picture"}
        </button>
        : <button type="button" onClick={() => picked && provider && void save(picked, provider.provider)} disabled={busy !== null || !picked} className={ADD_CONFIRM}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{busy ? "Adding…" : "Add model"}
        </button>}
    </>}>
      <p className={HEADING}>1 · Provider</p>
      {data ? <div className="mt-2 grid grid-cols-2 gap-2">
        {providers.map((item) => {
          const selected = item.provider === provider?.provider;
          return <button key={item.provider} type="button" aria-pressed={selected} disabled={busy !== null}
            onClick={() => { if (!selected) { setChosen(item.provider); pick(null); } }}
            className={clsx("flex min-h-[58px] items-center gap-2.5 rounded-xl border px-3 text-left transition", selected ? "border-cyan-300/35 bg-cyan-400/10 ring-1 ring-inset ring-cyan-300/10" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]")}>
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-black/20"><ProviderIcon provider={mediaVendor(item.provider)} className="h-4.5 w-4.5 text-white/80" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-caption font-medium text-white/80">{mediaCompany(item.provider)}</span>
              <span className={clsx("block truncate text-caption", item.configured === false ? "text-amber-200/80" : "text-white/45")}>
                {item.configured === false ? "Not set up" : isLocalMedia(item.provider) ? "This computer" : "API key"}
              </span>
            </span>
            {selected ? <Check className="h-3.5 w-3.5 shrink-0 text-cyan-300" /> : null}
          </button>;
        })}
      </div> : providersError ? <Notice tone="error" className="mt-2" action={<RetryButton onRetry={() => void refetch()} retrying={isFetching} />}>{providersError.message}</Notice>
        : <Working className="mt-2">Loading providers…</Working>}
      {data ? <p className="mt-2 text-caption text-white/45">These are the providers BawtHub can make {words.many} with.</p> : null}

      {provider?.configured === false && onSetUp && !isLocalMedia(provider.provider) ? <Notice tone="warning" className="mt-5"
        action={<button type="button" onClick={() => { onClose(); onSetUp(mediaVendor(provider.provider)); }} className="min-h-11 shrink-0 px-2 text-caption font-medium text-cyan-200 hover:text-cyan-100">Set up {mediaCompany(provider.provider)}</button>}>
        {mediaCompany(provider.provider)} needs an API key first.
      </Notice> : provider?.configured === false ? <Notice tone="warning" className="mt-5">
        {withoutSettingsPath(provider.unavailable_reason) || `${mediaCompany(provider.provider)} needs an API key first.`}{" "}
        {isLocalMedia(provider.provider) ? null : <Link to="/settings/models" onClick={onClose} className="underline underline-offset-2">Open Settings → Models</Link>}
      </Notice> : provider ? <div className="mt-5 border-t border-white/[0.08] pt-5">
        <ModelList key={provider.provider} kind={kind} provider={provider} picked={picked} onPick={pick} disabled={busy !== null} />
        {provider.list_names_kinds ? null : <TestBox provider={provider.provider} model={picked} testing={busy === "testing"} test={test} />}
        {checked ? <div className="mt-3 flex min-h-11 items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.025] px-3 py-2">
          <span className="min-w-0 text-body text-white/80">Make it the default for {words.many}</span>
          <Switch label={`Make it the default for ${words.many}`} on={makeDefault} onChange={setMakeDefault} disabled={busy !== null} />
        </div> : null}
        <div ref={end} className="scroll-mb-5" />
      </div> : null}
    </AddModelShell>
  );
}

function Working({ className, children }: { className?: string; children: ReactNode }) {
  return <div role="status" className={clsx("flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-4 text-caption text-white/40", className)}><Loader2 className="h-4 w-4 animate-spin" /> {children}</div>;
}

/** What the provider's key can use right now. */
function ModelList({ kind, provider, picked, onPick, disabled }: {
  kind: MediaKind;
  provider: MediaProviderCapabilities;
  picked: ListedMediaModel | null;
  onPick: (model: ListedMediaModel) => void;
  disabled: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ attempt: number; models?: ListedMediaModel[]; error?: string } | null>(null);
  // A list of everything the key can use starts narrowed to likely names; clearing the box shows the rest.
  const [query, setQuery] = useState(provider.list_names_kinds ? "" : "image");
  const id = provider.provider;
  useEffect(() => {
    const controller = new AbortController();
    mediaModelsApi.available(id, kind, controller.signal)
      .then((models) => setAnswer({ attempt, models }))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setAnswer({ attempt, error: reason instanceof Error ? reason.message : "Couldn't get the model list." });
      });
    return () => controller.abort();
  }, [id, kind, attempt]);

  const company = mediaCompany(id);
  const { one } = KIND_WORDS[kind];
  const models = answer?.models;
  const loading = answer?.attempt !== attempt;
  const needle = query.trim().toLowerCase();
  const shown = exactNameFirst(models?.filter((model) => `${model.model_id} ${model.display_name}`.toLowerCase().includes(needle)) ?? [],
    needle, (model) => [model.model_id, model.display_name]);
  const priced = models?.some((model) => model.price_usd !== null);

  return <>
    <p className={HEADING}>2 · Model</p>
    <p className="mt-1 text-caption text-white/45">
      {isLocalMedia(id) ? "Install or remove these in Studio → Video."
        : provider.list_names_kinds ? `The ${one} models your ${company} key can use${priced ? `, with ${company}'s own prices` : ""}.`
          : `Everything your ${company} key can use.`}
    </p>
    <div className="relative mb-2 mt-3">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" />
      <input value={query} onChange={(event) => setQuery(event.target.value)} disabled={disabled} aria-label="Search models" placeholder={`Search ${company} models…`}
        className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2.5 pl-9 pr-3 text-reading text-white/90 placeholder:text-white/40 focus:border-cyan-300/35 focus:outline-none disabled:opacity-60" />
    </div>
    <div className="max-h-80 space-y-1 overflow-y-auto rounded-xl border border-white/[0.08] bg-black/15 p-1.5">
      {loading ? <div role="status" className="flex items-center justify-center gap-2 py-8 text-caption text-white/35"><Loader2 className="h-4 w-4 animate-spin" /> Looking up models…</div>
        : answer?.error ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 py-1 pl-3"><p className="min-w-0 flex-1 basis-48 text-caption text-red-300/75">{answer.error}</p><RetryButton onRetry={() => setAttempt((value) => value + 1)} label="Retry loading models" /></div>
          : shown.length ? shown.map((model) => <ListedModel key={model.model_id} model={model} provider={id} selected={picked?.model_id === model.model_id} disabled={disabled} onPick={() => onPick(model)} />)
            : <p className="px-3 py-8 text-center text-caption text-white/50">{models?.length ? "No models match your search." : `${company} lists no ${one} models for your key.`}</p>}
    </div>
  </>;
}

function ListedModel({ model, provider, selected, disabled, onPick }: { model: ListedMediaModel; provider: string; selected: boolean; disabled: boolean; onPick: () => void }) {
  const warning = modelWarning({ provider, shutdown_date: model.shutdown_date, gone: false });
  const facts = [priceText(model.price_usd), model.image_input ? "can work from a photo" : null].filter(Boolean).join(" · ");
  return <button type="button" disabled={model.added || disabled} aria-pressed={selected} onClick={onPick}
    className={clsx("flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-default",
      selected ? "bg-cyan-400/12 ring-1 ring-inset ring-cyan-300/25" : "enabled:hover:bg-white/[0.05]")}>
    <span className="min-w-0 flex-1">
      <span className="block break-words text-reading font-semibold leading-snug text-white/90 [overflow-wrap:anywhere]">{model.model_id}</span>
      {warning || facts ? <span className={clsx("mt-0.5 block text-caption", warning ? "text-amber-200/80" : "text-white/60")}>{warning ?? facts}</span> : null}
    </span>
    {model.added ? <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white/[0.06] px-2 py-1 text-caption text-white/60"><Check className="h-3.5 w-3.5" />Added</span>
      : selected ? <Check className="h-4 w-4 shrink-0 text-cyan-300" /> : <ChevronRight className="h-4 w-4 shrink-0 text-white/45" />}
  </button>;
}

/** For a provider whose list doesn't say what a model makes: one real picture settles it. */
function TestBox({ provider, model, testing, test }: { provider: string; model: ListedMediaModel | null; testing: boolean; test: MediaModelTest | undefined }) {
  const company = mediaCompany(provider);
  if (testing) return <div role="status" className="mt-3 flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.025] p-3 text-body text-white/75"><Loader2 className="h-4 w-4 animate-spin" />Making a test picture…</div>;
  // The same answer covers a timeout or an empty balance, so another try stays possible.
  if (test && !test.ok) return <Notice tone="error" live className="mt-3">
    <p>{test.message}</p>
    <p className="mt-1 text-caption text-white/60">You can try again. Each test picture is charged to your {company} key.</p>
  </Notice>;
  if (test) return <Notice tone="success" live className="mt-3">
    <p>It works.{test.seconds == null ? null : ` Took ${secondsText(test.seconds)}.`}</p>
    {test.sample && test.result ? <div className="mt-3 grid max-w-[420px] grid-cols-2 gap-2.5">
      <figure><img src={test.sample} alt="" className="aspect-square w-full rounded-lg border border-white/10 object-cover" /><figcaption className="mt-1.5 text-caption text-white/60">Sample photo we sent</figcaption></figure>
      <figure><img src={test.result} alt="" className="aspect-square w-full rounded-lg border border-white/10 object-cover" /><figcaption className="mt-1.5 text-caption text-white/60">What came back: “the same mug on a beach”</figcaption></figure>
    </div> : null}
  </Notice>;
  if (model?.proven) return null;
  return <p className="mt-3 text-body leading-normal text-white/65">
    {company}&apos;s model list doesn&apos;t say which ones make pictures, or what they cost. {model ? `Make one test picture to check this one. It's charged to your ${company} key.` : "Pick one and we'll check it with one test picture."}
  </p>;
}
