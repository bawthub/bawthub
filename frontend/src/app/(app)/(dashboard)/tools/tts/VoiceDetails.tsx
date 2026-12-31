"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AudioLines, Loader2, Play, Save, Square } from "lucide-react";
import { mayDiscard } from "@/lib/ui/confirmAction";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { TOOL_BUTTON, type DetailsGuard } from "@/app/chat/voice/VoiceBrowser";
import type { AddProvider } from "@/app/voiceCatalog/addableVoices";
import type { AzureCatalogVoice } from "@/app/voiceCatalog/azureCatalog";
import { forgetListedClips, type VoiceAudition } from "@/app/voiceCatalog/useVoiceAudition";
import { fieldInput } from "./SectionCard";
import { applyEdits, pendingDelta, settleEdits, type Edits } from "./settingsEdits";
import type {
  AzureSettings, AzureVoiceConfig, MoshiVoiceConfig, PocketVoiceConfig, PocketWorkerVoice, TtsSettingsApi, TtsVoice,
} from "./ttsSettingsApi";

/** Save part of one voice over its latest saved row, so a rename or speed set meanwhile is kept. */
export async function saveVoicePart(
  api: TtsSettingsApi, provider: AddProvider, id: string, part: { enabled?: boolean; config?: object },
): Promise<TtsVoice> {
  const rows = ((await api.getConfig()).providers[provider]?.voices ?? []) as TtsVoice[];
  const row = rows.find((v) => v.id === id);
  if (!row) throw new Error("This voice was already deleted.");
  const config = Object.fromEntries(Object.entries({ ...row.config, ...part.config }).filter(([, v]) => v !== null && v !== undefined && v !== ""));
  const saved = await api.putVoice(provider, id, { name: row.name, enabled: part.enabled ?? row.enabled, config });
  forgetListedClips();
  return saved;
}

/** Whether Pocket's worker has this clone ready; null while that isn't known. */
export function pocketReady(voice: TtsVoice<PocketVoiceConfig>, worker: PocketWorkerVoice[] | null): boolean | null {
  if (!worker) return null;
  const state = worker.find((v) => v.voice_id === voice.config.voice_id);
  return !!state?.available && state.state_sha256 === voice.config.state_sha256 && state.model_revision === voice.config.model_revision;
}

/** What is wrong with a saved voice, shown on its row without opening anything. */
export function voiceProblem(provider: AddProvider, voice: TtsVoice, worker: PocketWorkerVoice[] | null): string | null {
  if (voice.unavailable_reason) {
    const path = (voice.config as Partial<MoshiVoiceConfig>).path_on_server ?? "";
    const other = /_enhanced\.wav$/i.test(path) ? ` Alternative: ${path.replace(/_enhanced(\.wav)$/i, "$1")}` : "";
    return `Unavailable: ${voice.unavailable_reason}${other}`;
  }
  return provider === "pocket" && pocketReady(voice as TtsVoice<PocketVoiceConfig>, worker) === false
    ? "Missing or incompatible voice state" : null;
}

type Props = {
  provider: AddProvider;
  voice: TtsVoice;
  /** Saves over the latest row and refreshes every list; throws when it can't. */
  onSave: (part: { enabled?: boolean; config?: object }) => Promise<void>;
  onStudio: () => void;
  guardRef: DetailsGuard;
  /** Unsaved changes came or went; false once it closes. */
  onDirty: (dirty: boolean) => void;
  azure: { settings: AzureSettings; meta: AzureCatalogVoice | undefined };
  audition: VoiceAudition;
  pocketWorker: PocketWorkerVoice[] | null;
};

/** TASK-4958: everything about one saved voice that its row's buttons don't cover. */
export default function VoiceDetails({ provider, voice, onSave, onStudio, guardRef, onDirty, azure, audition, pocketWorker }: Props) {
  // The box moves at once; the row under it follows once saved.
  const [showing, setShowing] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const show = async (enabled: boolean) => {
    setShowing(enabled);
    setError(null);
    try {
      await onSave({ enabled });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setShowing(null);
    }
  };
  const editor = { onSave, guardRef, onDirty };
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="flex min-h-8 items-center gap-2 text-label text-white/85 pointer-coarse:min-h-11">
        <input type="checkbox" checked={showing ?? voice.enabled} disabled={showing !== null} onChange={(e) => void show(e.target.checked)}
          className="h-4 w-4 accent-cyan-400 disabled:opacity-50" />
        Show in voice pickers
      </label>
      <button type="button" onClick={onStudio} className={TOOL_BUTTON}><AudioLines aria-hidden="true" className="h-3.5 w-3.5" />Open in Speech Studio</button>
    </div>
    {error && <p role="alert" className="text-caption text-rose-200">Couldn&apos;t change that: {error}</p>}
    {provider === "moshi" && <MoshiDetails voice={voice as TtsVoice<MoshiVoiceConfig>} {...editor} />}
    {provider === "azure" && <AzureDetails voice={voice as TtsVoice<AzureVoiceConfig>} {...azure} audition={audition} {...editor} />}
    {provider === "pocket" && <PocketDetails voice={voice as TtsVoice<PocketVoiceConfig>} worker={pocketWorker} />}
  </>;
}

/** A voice's own fields: only what was typed is kept, over whatever is saved now. */
function useVoiceFields<T extends object>(voice: TtsVoice, saved: T, { onSave, guardRef, onDirty }: Pick<Props, "onSave" | "guardRef" | "onDirty">) {
  const [edits, setEdits] = useState<Edits<T>>({});
  const [state, setState] = useState<{ saving?: boolean; saved?: boolean; error?: string }>({});
  const values = applyEdits(saved, edits);
  const delta = pendingDelta(saved, edits);
  const dirty = Object.keys(delta).length > 0;
  const discard = () => { setEdits({}); setState({}); };
  useSaveSection({ dirty, discard });
  const name = useRef(voice.name);
  useEffect(() => { name.current = voice.name || voice.id; }, [voice.name, voice.id]);
  useEffect(() => {
    const ask = () => mayDiscard(dirty, { title: `Discard changes to ${name.current}?`, description: "What you changed in its details isn't saved." });
    guardRef.current = ask;
    return () => { if (guardRef.current === ask) guardRef.current = null; };
  }, [guardRef, dirty]);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [onDirty, dirty]);
  const save = async () => {
    setState({ saving: true });
    try {
      await onSave({ config: delta });
      setEdits((now) => settleEdits(now, delta));
      setState({ saved: true });
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : "Couldn't save." });
    }
  };
  const set = (next: Partial<T>) => { setEdits((now) => ({ ...now, ...next })); setState((now) => (now.saving ? now : {})); };
  return { values, set, dirty, discard, save, state };
}

function EditorButtons({ fields, invalid = false, children }: {
  fields: Pick<ReturnType<typeof useVoiceFields>, "dirty" | "discard" | "save" | "state">; invalid?: boolean; children?: ReactNode;
}) {
  const { dirty, discard, save, state } = fields;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {state.error ? <p role="alert" className="mr-auto text-caption text-rose-200">Couldn&apos;t save: {state.error}</p>
        : state.saved && !dirty ? <p role="status" className="mr-auto text-caption text-emerald-200">Saved.</p>
          : dirty && <p className="mr-auto text-caption text-amber-200">Unsaved changes</p>}
      {children}
      <button type="button" onClick={discard} disabled={!dirty || state.saving} className={`${TOOL_BUTTON} disabled:opacity-40`}>Discard</button>
      <button type="button" onClick={() => void save()} disabled={!dirty || invalid || state.saving}
        className={`${TOOL_BUTTON} border-emerald-300/60 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-40`}>
        {state.saving ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Save aria-hidden="true" className="h-3.5 w-3.5" />}Save
      </button>
    </div>
  );
}

const FIELD = "flex flex-col text-caption text-white/65";

type EditorProps<C> = { voice: TtsVoice<C> } & Pick<Props, "onSave" | "guardRef" | "onDirty">;

function MoshiDetails({ voice, onSave, guardRef, onDirty }: EditorProps<MoshiVoiceConfig>) {
  const trimmed = (part: { config?: object }) => ({
    config: Object.fromEntries(Object.entries(part.config ?? {}).map(([k, v]) => [k, String(v).trim()])),
  });
  const fields = useVoiceFields(voice, { path_on_server: voice.config.path_on_server, description: voice.config.description ?? "" },
    { onSave: (part) => onSave(trimmed(part)), guardRef, onDirty });
  const { values, set } = fields;
  return (
    <div className="space-y-2">
      <label className={FIELD}>Description
        <input value={values.description} onChange={(e) => set({ description: e.target.value })} className={`${fieldInput} mt-1`} />
      </label>
      <label className={FIELD}>Path on the voice server
        <input value={values.path_on_server} onChange={(e) => set({ path_on_server: e.target.value })} className={`${fieldInput} mt-1`} />
      </label>
      <EditorButtons fields={fields} invalid={!values.path_on_server.trim()} />
    </div>
  );
}

const ROLES = ["Girl", "Boy", "YoungAdultFemale", "YoungAdultMale", "OlderAdultFemale", "OlderAdultMale", "SeniorFemale", "SeniorMale"];
const list = (csv?: string) => (csv ?? "").split(",").map((s) => s.trim()).filter(Boolean);
/** The saved choice stays selectable even when Azure's list doesn't have it. */
const withSaved = (options: string[], current: string | null) => (current && !options.includes(current) ? [current, ...options] : options);

/** What an Azure preview is spoken with: the voice's own tuning over the saved Azure defaults. */
export function azurePreviewBody(voiceId: string, tuning: AzureVoiceConfig, settings: AzureSettings) {
  const all = { ...tuning, rate: settings.default_rate, pitch: settings.default_pitch, volume: settings.default_volume };
  return { voice: voiceId, ...Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null && v !== undefined && v !== "")) };
}

function AzureDetails({ voice, settings, meta, audition, onSave, guardRef, onDirty }: EditorProps<AzureVoiceConfig> & {
  settings: AzureSettings; meta: AzureCatalogVoice | undefined; audition: VoiceAudition;
}) {
  const saved = { style: voice.config.style ?? null, style_degree: voice.config.style_degree ?? null, role: voice.config.role ?? null };
  const fields = useVoiceFields<typeof saved>(voice, saved, { onSave, guardRef, onDirty });
  const { values, set } = fields;
  const styles = withSaved(list(meta?.extras.style_list), values.style);
  const listedRoles = list(meta?.extras.role_list);
  const roles = withSaved(listedRoles.length ? listedRoles : meta?.extras.supports_role ? ROLES : [], values.role);
  const none = (what: string) => <span className="mt-1 py-1 text-white/55">{meta ? `This voice has no ${what}` : `Azure's list of ${what} isn't available right now`}</span>;
  const key = `details:${voice.id}`;
  const loading = audition.loadingKey === key;
  const playing = audition.playingKey === key;
  return (
    <div className="space-y-2">
      <label className={FIELD}>Style
        {styles.length === 0 ? none("styles") : (
          <select value={values.style ?? ""} onChange={(e) => set(e.target.value ? { style: e.target.value } : { style: null, style_degree: null })} className={`${fieldInput} mt-1`}>
            <option value="">Neutral (no override)</option>
            {styles.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
      </label>
      {values.style && (
        <label className={FIELD}>Style degree
          <input type="number" min={0.01} max={2} step={0.05} value={values.style_degree ?? ""} placeholder="1 (default)"
            onChange={(e) => set({ style_degree: e.target.value === "" ? null : Number(e.target.value) })} className={`${fieldInput} mt-1`} />
        </label>
      )}
      <label className={FIELD}>Role
        {roles.length === 0 ? none("roles") : (
          <select value={values.role ?? ""} onChange={(e) => set({ role: e.target.value || null })} className={`${fieldInput} mt-1`}>
            <option value="">No role override</option>
            {roles.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        )}
      </label>
      {audition.error?.key === key && <p role="alert" className="text-caption text-rose-200">Couldn&apos;t play: {audition.error.message}</p>}
      <EditorButtons fields={fields} invalid={values.style_degree !== null && !(values.style_degree >= 0.01 && values.style_degree <= 2)}>
        <button type="button" disabled={!values.style && !values.role && values.style_degree === null}
          onClick={() => set({ style: null, style_degree: null, role: null })} className={`${TOOL_BUTTON} disabled:opacity-40`}>Clear</button>
        <button type="button" aria-busy={loading} className={TOOL_BUTTON}
          onClick={() => void audition.toggle({ kind: "preview", key, body: azurePreviewBody(voice.id, values, settings) }, "")}>
          {loading ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : playing ? <Square aria-hidden="true" className="h-3 w-3" /> : <Play aria-hidden="true" className="h-3.5 w-3.5" />}
          {loading || playing ? "Stop" : "Preview"}
        </button>
      </EditorButtons>
    </div>
  );
}

function PocketDetails({ voice, worker }: { voice: TtsVoice<PocketVoiceConfig>; worker: PocketWorkerVoice[] | null }) {
  const ready = pocketReady(voice, worker);
  return (
    <dl className="space-y-1.5 break-all text-caption text-white/75 [&_dt]:text-white/55">
      <dt>Voice state</dt>
      <dd className={ready ? "text-emerald-200" : "text-amber-200"}>
        {ready === null ? "Unknown: the Pocket worker didn't answer" : ready ? "Ready" : "Missing or incompatible"}
      </dd>
      <dt>Recording</dt><dd>{voice.config.source_label}</dd>
      <dt>Recording SHA-256</dt><dd>{voice.config.source_sha256}</dd>
      <dt>Model revision</dt><dd>{voice.config.model_revision}</dd>
      <dt>Voice state SHA-256</dt><dd>{voice.config.state_sha256}</dd>
    </dl>
  );
}
