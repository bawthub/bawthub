import { type Dispatch, type SetStateAction, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { useVoiceCapability } from "@/app/VoiceCapability";
import { ModelSelect } from "@/app/models/ModelSelect";
import { ApiKeyFlow } from "@/app/providers/ProviderConnections";
import type { useProviders } from "@/app/providers/useProviders";
import { jobModelEndpoint, useJobEndpoints } from "@/app/tools/jobModel";
import { modelAndAccount, useAccountOf, useNarratorDefault } from "@/app/tools/narratorModel";
import { endpointRef } from "@/app/tools/routing/api";
import { GLOBAL_SETTINGS, runtimeSetting, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import { usePreference, usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { Button, Notice, RadioGroup } from "@/lib/ui";
import { ADMIN_ONLY_VALUE } from "@/lib/useIsAdmin";
import RetryButton from "../../../tasks/_components/RetryButton";
import { callVoiceOptions, liveVoiceAccount, useLiveVoiceOptions, type LiveVoiceOptions } from "../_lib/liveVoice";
import type { BotEditorForm } from "../_lib/types";
import { buildVoiceSelectOptions } from "../_lib/voiceOptions";
import { BotVoiceSelect } from "./BotVoiceSelect";
import { VoiceOutputFlags } from "./FeatureFlagsSection";

type Props = {
  slug: string;
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  /** The form as last loaded or saved. */
  saved: BotEditorForm | null;
  voices: readonly MultiProviderVoice[];
  /** The provider accounts, for the one live calls use. */
  accounts: ReturnType<typeof useProviders>;
  onToggle: (field: keyof BotEditorForm) => void;
  /** Just the values, for someone who isn't an admin. */
  readOnly?: boolean;
};

const LABEL = "text-label font-semibold text-white/90";
const NOTE = "text-label leading-snug text-white/65";
const PICKER = "min-h-11";
const NO_PICKS: Record<string, string> = {};
/** Who answers on a Narrator call (TASK-4696). */
const ANSWERS = { wait: "Wait for the bot", answer: "Answer when it can" };
/** What a Narrator calls the bot after its name (TASK-4872). */
const PRONOUNS = [
  { value: "voice", label: "Go by the voice" }, { value: "he", label: "He" }, { value: "she", label: "She" }, { value: "they", label: "They" },
];

/** What a bot sounds like: the voice that reads its replies, and the one its live calls use (TASK-4655). */
export function VoiceOutputSection({ slug, form, setForm, saved, voices, accounts, onToggle, readOnly = false }: Props) {
  const globals = useRuntimeSettings(GLOBAL_SETTINGS).data;
  const stored = runtimeSetting(globals, "default_voice");
  const appDefault = !globals ? undefined : typeof stored === "string" && stored ? stored : null;
  const normalOptions = useMemo(
    () => buildVoiceSelectOptions(voices, form.default_voice, appDefault), [voices, form.default_voice, appDefault]);
  const normalName = normalOptions.find((option) => option.value === form.default_voice)?.label ?? form.default_voice;
  const live = useLiveVoiceOptions();
  const voiceOff = useVoiceCapability() === "off";
  // The signed-in person's own pick from chat, which they hear instead of the setting here (TASK-4666).
  const { loading: picksLoading, setEntry } = usePreferences();
  const [picks] = usePreference<Record<string, string>>(ACCOUNT_PREF_KEYS.voiceOverrides, NO_PICKS);
  const pick = picks[slug] && picks[slug] !== form.default_voice ? picks[slug] : null;
  const pickName = pick && (voices.find((voice) => voice.id === pick)?.name || pick);
  const silent = !pick && !form.default_voice && appDefault === null;
  const pickNote = pick && !voiceOff && (
    <Notice tone="info" size="sm" action={
      <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setEntry(ACCOUNT_PREF_KEYS.voiceOverrides, slug, null)}>Clear my chat voice</Button>}>
      You hear <strong className="font-semibold">{pickName}</strong>, because you picked it for this bot in chat. Clear it to hear the normal voice set here.
    </Notice>
  );
  const pronoun = PRONOUNS.find((option) => option.value === form.pronoun) ?? PRONOUNS[0];
  const flags = <VoiceOutputFlags form={form} onToggle={onToggle} readOnly={readOnly} />;

  if (readOnly) {
    // The server keeps the last two from someone who isn't an admin, so the form only holds their defaults.
    return (
      <div className="space-y-3">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 @[28rem]:grid-cols-2">
          {[["Normal voice", normalName], ["Live calls", ADMIN_ONLY_VALUE],
            ...(voiceOff ? [] : [["He, she or they", ADMIN_ONLY_VALUE]])].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-caption text-white/60">{label}</dt>
              <dd className="text-body text-white/85 [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
        {pickNote}
        {flags}
      </div>
    );
  }

  return (
    <div className="space-y-3.5 p-1.5">
      <div className="space-y-1.5">
        <p className={LABEL}>Normal voice</p>
        <p className={NOTE}>Reads chat replies aloud.</p>
        <BotVoiceSelect value={form.default_voice} onChange={(default_voice) => setForm((prev) => prev && { ...prev, default_voice })}
          options={normalOptions} inherited={appDefault} ariaLabel="Normal voice" triggerClassName={PICKER} />
        {pickNote}
        {silent && !picksLoading && !voiceOff && (
          <Notice tone="warning" size="sm">
            This bot has no voice, so its replies can&apos;t be read aloud. Choose one here, or{" "}
            <Link to="/voice/voices" className="underline">set a default for every bot</Link>.
          </Notice>
        )}
      </div>
      {!voiceOff && (
        <div className="space-y-1.5">
          <p className={LABEL}>He, she or they</p>
          <RadioGroup label="He, she or they" orientation="horizontal" size="md" className="!grid grid-cols-2 !gap-2" value={pronoun.value} options={PRONOUNS}
            onChange={(picked) => setForm((prev) => prev && { ...prev, pronoun: picked === "voice" ? "" : picked })} />
          <p className={NOTE}>{pronoun.value === "voice"
            ? "On calls, Narrator says this bot’s name, then “he” or “she” to match its voice. If the voice doesn’t say which, it keeps using the name."
            : `On calls, Narrator says this bot’s name, then “${pronoun.value}”.`}</p>
        </div>
      )}
      {/* An install without voice has no calls to set up; the note above says so. */}
      {!voiceOff && <LiveCalls slug={slug} form={form} setForm={setForm} saved={saved} accounts={accounts} live={live}
        normalVoice={silent || picksLoading ? null : pickName ? `${pickName}, your chat voice` : form.default_voice ? normalName : "the app default"} />}
      {flags}
    </div>
  );
}

function LiveCalls({ slug, form, setForm, saved, accounts, live, normalVoice }: Pick<Props, "slug" | "form" | "setForm" | "saved" | "accounts"> & {
  live: ReturnType<typeof useLiveVoiceOptions>;
  /** The voice heard when calls use the normal one, in words; null when there isn't one or it isn't known yet. */
  normalVoice: string | null;
}) {
  const on = !!form.live_voice_model;
  const mode = on ? "live" : form.narrates_calls ? "narrator" : "normal";
  const edited = !!saved && (["live_voice_model", "narrates_calls", "narrator_model", "live_voice_name", "live_voice_answers"] as const).some((key) => form[key] !== saved[key]);

  const account = liveVoiceAccount(accounts.providers);
  const connected = account?.connection.connected ?? false;
  const broken = connected && account?.health?.state === "broken";

  const choose = (mode: "normal" | "narrator" | "live") => {
    // It may have been connected in another window since this page opened.
    if (mode === "live" && !on && !connected) void accounts.refresh();
    setForm((prev) => prev && (mode === "live"
      ? { ...prev, narrates_calls: false, narrator_model: saved?.narrator_model ?? prev.narrator_model, live_voice_model: prev.live_voice_model || saved?.live_voice_model || live.data?.model || "" }
      // The hidden picks go back too, so they can't be saved unseen.
      : { ...prev, narrates_calls: mode === "narrator", live_voice_model: "",
        narrator_model: mode === "narrator" ? prev.narrator_model : saved?.narrator_model ?? prev.narrator_model, live_voice_name: saved?.live_voice_name ?? prev.live_voice_name,
        live_voice_answers: saved?.live_voice_answers ?? prev.live_voice_answers }));
  };

  return (
    <div className="space-y-2.5 border-t border-white/10 pt-3">
      <p className={LABEL}>Live calls</p>
      <RadioGroup label="Live calls" orientation="horizontal" size="md" className="!gap-2" value={mode} onChange={choose}
        options={[
          { value: "normal", label: "Read the full reply" },
          { value: "narrator", label: "Narrator" },
          { value: "live", label: "OpenAI Narrator", disabled: !on && !live.data },
        ]} />
      {mode === "narrator" && <p className={NOTE}>The bot tells you the short version of what it writes, in the normal voice. The full answer is in chat. To shorten it, what the bot writes is sent to the Narrator model.</p>}
      {mode === "narrator" && <NarratorModel slug={slug} form={form} setForm={setForm} saved={saved} accounts={accounts} />}
      {on && <p className={NOTE}>OpenAI Narrator is a separate voice. It tells you the short version of what the bot writes. The full answer is in chat.</p>}
      {live.isError && !live.data && (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 text-label text-rose-200">
          <span>Couldn&apos;t load OpenAI Narrator&apos;s voices.</span>
          <RetryButton onRetry={() => void live.refetch()} retrying={live.isFetching} />
        </div>
      )}
      {on ? <OpenAiVoice form={form} setForm={setForm} accounts={accounts} account={account} connected={connected} broken={broken} options={live.data} />
        : mode === "normal" && <p className={NOTE}>The bot reads its whole reply aloud in the normal voice{normalVoice ? ` (${normalVoice})` : ""}.</p>}
      {edited && (!on || (connected && !broken)) && <p role="status" className={NOTE}>Applies to the next call.</p>}
    </div>
  );
}

/** Why a bot has no Narrator model until someone picks one for it. */
const PICK_ONE = {
  private: "This bot is private, so only a model you choose here is used.",
  local: "This bot runs on a local model, so BawtHub won't pick an online one for it. Choose the model to use.",
  no_haiku: "Narrator needs a model. Choose one to use it.",
  disconnected: "The Narrator model set for every bot isn't connected. Connect its account again, or choose a model here.",
};

/** The model that writes what Narrator says, and whose account it runs on (TASK-4751). */
function NarratorModel({ slug, form, setForm, saved, accounts }: Pick<Props, "slug" | "form" | "setForm" | "saved" | "accounts">) {
  const list = useJobEndpoints("narrator");
  const fallback = useNarratorDefault(slug, saved);
  const accountOf = useAccountOf(accounts.providers);
  const chosen = form.narrator_model;
  const inherited = fallback.data?.model;
  const why = fallback.data?.why_none;
  const note = why && (why === "private" || !chosen) ? PICK_ONE[why] : null;

  return (
    <div className="space-y-1.5">
      <p className={LABEL}>Narrator model</p>
      <ModelSelect mode="endpoint" triggerClassName={PICKER}
        // -1: a saved model this list can't match still shows by name.
        value={chosen ? jobModelEndpoint(chosen, list.data ?? [])?.id ?? -1 : null} currentLabel={chosen || null}
        onChange={(picked) => setForm((prev) => prev && { ...prev, narrator_model: picked ? endpointRef(picked) : "" })}
        endpoints={list.data} loading={list.isLoading} error={list.error?.message ?? null} accountOf={accountOf}
        includeNone={!!inherited} noneLabel={inherited ? `Default: ${modelAndAccount(inherited, list.data ?? [], accountOf)}` : undefined}
        placeholder={fallback.isLoading ? "Loading…" : "Choose a model…"} footerNote={note} />
      {note && <p className={NOTE}>{note}</p>}
      {fallback.isError && !fallback.data && !chosen && (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 text-label text-rose-200">
          <span>Couldn&apos;t load the default Narrator model.</span>
          <RetryButton onRetry={() => void fallback.refetch()} retrying={fallback.isFetching} />
        </div>
      )}
    </div>
  );
}

/** " · Claude Haiku 5.5 · Work", for someone who can't change it. */
function OpenAiVoice({ form, setForm, accounts, account, connected, broken, options }: Pick<Props, "form" | "setForm" | "accounts"> & {
  account: ReturnType<typeof liveVoiceAccount>;
  connected: boolean;
  /** Connected, but the key is refused. */
  broken: boolean;
  options: LiveVoiceOptions | undefined;
}) {
  const { providers, loading, error, refresh } = accounts;
  const [connecting, setConnecting] = useState(false);
  const voice = form.live_voice_name || options?.default_voice || "";
  const price = options?.usd_per_minute;

  return (
    <div className="space-y-2.5">
      {error && !providers && (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 text-label text-rose-200">
          <span>Couldn&apos;t check the OpenAI connection.</span>
          <RetryButton onRetry={() => void refresh()} retrying={loading} />
        </div>
      )}
      {connected && !broken && (
        <p className="flex items-center gap-1.5 text-label text-emerald-300">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />OpenAI API connected
        </p>
      )}
      {account && (!connected || broken) && (
        <Notice tone="warning" live title={broken || account.connection.status === "error" ? "The OpenAI API key isn't working." : "The OpenAI API isn't connected."}
          action={connecting ? undefined
            : <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setConnecting(true)}>{broken ? "Replace the key" : "Connect OpenAI API"}</Button>}>
          {broken && account.health?.detail && <p>{account.health.detail}</p>}
          <p>Calls still use the normal voice. A ChatGPT subscription won&apos;t work here.</p>
        </Notice>
      )}
      {connecting && account && (
        <div className="rounded-lg border border-white/10 p-3">
          <ApiKeyFlow providerId={account.id} credentialLabel={account.credential_label} credentialHelp={account.credential_help} setupUrl={account.setup_url}
            onDone={() => { setConnecting(false); void refresh(); }} onCancel={() => setConnecting(false)} />
        </div>
      )}
      {(connected || !account) && (
        <>
          <div className="space-y-1.5">
            <p className={LABEL}>OpenAI Narrator&apos;s voice</p>
            <BotVoiceSelect kind="call" value={voice} options={callVoiceOptions(options, voice)} ariaLabel="OpenAI Narrator's voice"
              searchPlaceholder="Search by name or accent" triggerClassName={PICKER}
              onChange={(live_voice_name) => setForm((prev) => prev && { ...prev, live_voice_name })} />
          </div>
          <div className="space-y-1.5">
            <p className={LABEL}>When you ask something</p>
            <RadioGroup label="When you ask something" orientation="horizontal" size="md" className="!gap-2"
              value={form.live_voice_answers ? "answer" : "wait"}
              onChange={(mode) => setForm((prev) => prev && { ...prev, live_voice_answers: mode === "answer" ? mode : "" })}
              options={[{ value: "wait", label: ANSWERS.wait }, { value: "answer", label: ANSWERS.answer }]} />
            <p className={NOTE}>{form.live_voice_answers
              ? "OpenAI Narrator can answer from what’s already in this conversation. Otherwise it asks the bot."
              : "OpenAI Narrator waits for the bot’s answer, then summarizes it aloud."}</p>
          </div>
        </>
      )}
      <p className={NOTE}>
        OpenAI listens and speaks on calls. It charges {price
          ? <strong className="font-semibold text-white/90">${price.toFixed(2)} per minute</strong> : "by the minute"} of active audio, in addition to the bot&apos;s usual costs.
      </p>
      {connected && <p className={NOTE}>If OpenAI disconnects, the call continues with the normal voice.</p>}
    </div>
  );
}
