import { type Dispatch, type SetStateAction, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { useVoiceCapability } from "@/app/VoiceCapability";
import { ApiKeyFlow } from "@/app/providers/ProviderConnections";
import type { useProviders } from "@/app/providers/useProviders";
import { GLOBAL_SETTINGS, runtimeSetting, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import { usePreference, usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { Button, Notice, RadioGroup } from "@/lib/ui";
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
  const flags = <VoiceOutputFlags form={form} onToggle={onToggle} readOnly={readOnly} />;

  if (readOnly) {
    const callVoice = callVoiceOptions(live.data, form.live_voice_name)
      .find((option) => option.value === (form.live_voice_name || live.data?.default_voice))?.label;
    return (
      <div className="space-y-3">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 @[28rem]:grid-cols-2">
          {[["Normal voice", normalName],
            ["Live calls", form.live_voice_model ? ["OpenAI Narrator", callVoice, form.live_voice_answers ? ANSWERS.answer : ANSWERS.wait].filter(Boolean).join(" · ") : pickName ? `${pickName}, your chat voice` : "The normal voice"]].map(([label, value]) => (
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
      {/* An install without voice has no calls to set up; the note above says so. */}
      {!voiceOff && <LiveCalls form={form} setForm={setForm} saved={saved} accounts={accounts} live={live}
        normalVoice={silent || picksLoading ? null : pickName ? `${pickName}, your chat voice` : form.default_voice ? normalName : "the app default"} />}
      {flags}
    </div>
  );
}

function LiveCalls({ form, setForm, saved, accounts, live, normalVoice }: Pick<Props, "form" | "setForm" | "saved" | "accounts"> & {
  live: ReturnType<typeof useLiveVoiceOptions>;
  /** The voice heard when calls use the normal one, in words; null when there isn't one or it isn't known yet. */
  normalVoice: string | null;
}) {
  const on = !!form.live_voice_model;
  const edited = !!saved && (["live_voice_model", "live_voice_name", "live_voice_answers"] as const).some((key) => form[key] !== saved[key]);

  const account = liveVoiceAccount(accounts.providers);
  const connected = account?.connection.connected ?? false;
  const broken = connected && account?.health?.state === "broken";

  const choose = (mode: "normal" | "live") => {
    // It may have been connected in another window since this page opened.
    if (mode === "live" && !on && !connected) void accounts.refresh();
    setForm((prev) => prev && (mode === "live"
      ? { ...prev, live_voice_model: prev.live_voice_model || saved?.live_voice_model || live.data?.model || "" }
      // The hidden picks go back too, so they can't be saved unseen.
      : { ...prev, live_voice_model: "", live_voice_name: saved?.live_voice_name ?? prev.live_voice_name,
        live_voice_answers: saved?.live_voice_answers ?? prev.live_voice_answers }));
  };

  return (
    <div className="space-y-2.5 border-t border-white/10 pt-3">
      <p className={LABEL}>Live calls</p>
      <RadioGroup label="Live calls" orientation="horizontal" size="md" className="!gap-2" value={on ? "live" : "normal"} onChange={choose}
        options={[
          { value: "normal", label: "Use the normal voice" },
          { value: "live", label: "OpenAI Narrator", disabled: !on && !live.data },
        ]} />
      {on && <p className={NOTE}>OpenAI Narrator is a separate voice. It tells you the short version of what the bot writes. The full answer is in chat.</p>}
      {live.isError && !live.data && (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 text-label text-rose-200">
          <span>Couldn&apos;t load OpenAI Narrator&apos;s voices.</span>
          <RetryButton onRetry={() => void live.refetch()} retrying={live.isFetching} />
        </div>
      )}
      {on ? <OpenAiVoice form={form} setForm={setForm} accounts={accounts} account={account} connected={connected} broken={broken} options={live.data} />
        : normalVoice && <p className={NOTE}>Calls and read-aloud both use {normalVoice}.</p>}
      {edited && (!on || (connected && !broken)) && <p role="status" className={NOTE}>Applies to the next call.</p>}
    </div>
  );
}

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
