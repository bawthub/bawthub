import type { ReactNode } from "react";
import { parseNumberInput } from "../_lib/numberInput";
import { SaveState, SubHeading, fieldInput } from "./SectionCard";
import type { MoshiFieldMeta, MoshiSettings } from "./ttsSettingsApi";
import type { SettingsDraft } from "./useSettingsDraft";

type Key = keyof MoshiSettings;
const SPEECH: readonly Key[] = ["temp", "cfg_coef", "n_q"];
const PAUSES: readonly Key[] = ["padding_between", "initial_padding", "final_padding", "max_padding"];

/** Every Moshi setting. All but Idle sleep apply to all its voices after an engine restart. */
export default function MoshiSection({ draft, defaults, fields }: {
  draft: SettingsDraft<MoshiSettings>; defaults: MoshiSettings; fields: MoshiFieldMeta[];
}) {
  const { draft: values, set } = draft;
  const keys = Object.keys(defaults) as Key[];
  const allDefault = keys.every((k) => values[k] === defaults[k]);
  const known = (wanted: readonly Key[]) => wanted.flatMap((key) => fields.find((f) => f.key === key) ?? []);
  // A setting this page doesn't know yet still shows, with the engine's own.
  const rest = fields.filter((f) => f.key !== "padding_bonus" && !SPEECH.includes(f.key) && !PAUSES.includes(f.key));
  const bonus = fields.find((f) => f.key === "padding_bonus");
  const field = (meta: MoshiFieldMeta) => <NumberField key={meta.key} meta={meta} draft={draft} defaults={defaults} />;
  const box = (key: Key, label: string, hint: string, control: ReactNode) => (
    <Box key={key} label={label} hint={hint} isDefault={values[key] === defaults[key]} fallback={defaults[key]}
      onDefault={() => set(key, defaults[key])}>{control}</Box>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-white/55">Amber = differs from the default.</p>
        <div className="flex flex-wrap items-center gap-2">
          <SaveState dirty={draft.dirty} status={draft.status} />
          <button type="button" onClick={() => keys.forEach((k) => set(k, defaults[k]))} disabled={allDefault}
            className="rounded-md border border-amber-300/35 bg-amber-500/12 px-2 py-0.5 text-caption text-amber-100 hover:bg-amber-500/20 disabled:opacity-40 pointer-coarse:min-h-11">
            Reset all to defaults
          </button>
        </div>
      </div>
      {bonus && <PauseSlider meta={bonus} value={values.padding_bonus} fallback={defaults.padding_bonus} onChange={(v) => set("padding_bonus", v)} />}
      <Group title="Speech and voice">{known(SPEECH).map(field)}</Group>
      <Group title="Pauses">{known(PAUSES).map(field)}</Group>
      <Group title="Engine and files">
        {values.idle_sleep_minutes !== undefined && box("idle_sleep_minutes", "Idle sleep (minutes)",
          "Stops Moshi after this long unused, which frees its GPU memory. It starts again on the next use. 0 = never. No restart needed.",
          <input type="number" min={0} max={1440} step={1} value={values.idle_sleep_minutes} aria-label="Idle sleep (minutes)"
            onChange={(e) => { const v = parseNumberInput(e.target.value); if (v !== undefined) set("idle_sleep_minutes", Math.round(Math.min(1440, Math.max(0, v)))); }}
            className={`${fieldInput} mt-2 max-w-24`} />)}
        {rest.map(field)}
        {([
          ["default_voice", "Default voice path", "Used when a client doesn't specify a voice."],
          ["voice_folder", "Voice folder", "Glob for voice model files on the TTS server."],
        ] as const).map(([key, label, hint]) => box(key, label, hint,
          <input value={values[key]} onChange={(e) => set(key, e.target.value)} aria-label={label} className={`${fieldInput} mt-2`} />))}
        {box("cfg_is_no_text", "CFG uses no-text baseline", "Leave on for standard classifier-free guidance.",
          <label className="mt-2 inline-flex items-center gap-2 text-caption text-white/80 pointer-coarse:min-h-11">
            <input type="checkbox" checked={values.cfg_is_no_text} onChange={(e) => set("cfg_is_no_text", e.target.checked)}
              aria-label="CFG uses no-text baseline" className="h-4 w-4 accent-cyan-400" />
            {values.cfg_is_no_text ? "On" : "Off"}
          </label>)}
      </Group>
    </div>
  );
}

/** Padding Bonus turned around: right is shorter pauses, which is a lower bonus. */
function PauseSlider({ meta, value, fallback, onChange }: { meta: MoshiFieldMeta; value: number; fallback: number; onChange: (value: number) => void }) {
  // `+ 0` turns -0 into 0.
  const flip = (v: number) => Math.round(-v * 100) / 100 + 0;
  const word = value === fallback ? "Default" : value < fallback ? "Shorter" : "Longer";
  return (
    <section className={`rounded-xl border bg-white/5 p-3 sm:p-4 ${value === fallback ? "border-white/10" : "border-amber-300/30"}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-[1_1_14rem]">
          <h3 className="text-body font-semibold text-white">Pauses while speaking</h3>
          <p className="mt-0.5 text-caption text-white/70">Shorter pauses sound quicker. The words themselves stay the same speed.</p>
          <p className="mt-0.5 text-caption text-white/55">All Moshi voices · Requires an engine restart</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-body text-cyan-100">{word}</span>
          <button type="button" onClick={() => onChange(fallback)} disabled={value === fallback} aria-label="Reset pauses while speaking"
            className="rounded border border-amber-300/35 bg-amber-500/12 px-1.5 py-0.5 text-caption text-amber-100 hover:bg-amber-500/20 disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:px-3">
            Reset
          </button>
        </div>
      </div>
      <input type="range" min={flip(meta.max ?? 2)} max={flip(meta.min ?? -2)} step={meta.step ?? 0.1} value={flip(value)}
        onChange={(e) => onChange(flip(Number(e.target.value)))}
        aria-label="Pauses while speaking" aria-valuetext={`${word}, ${meta.label} ${value.toFixed(1)}`}
        className={`mt-3 w-full pointer-coarse:min-h-11 ${value === fallback ? "accent-cyan-400" : "accent-amber-400"}`} />
      <div className="grid grid-cols-3 text-caption text-white/70">
        <span>Longer</span><span className="text-center">Default</span><span className="text-right">Shorter</span>
      </div>
      <p className="mt-2 text-caption text-white/55">{meta.label}: <span className="tabular-nums text-white/80">{value.toFixed(1)}</span></p>
    </section>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="@container space-y-2">
      <SubHeading title={title} />
      <div className="grid grid-cols-1 gap-2 @[34rem]:grid-cols-2 @[56rem]:grid-cols-3">{children}</div>
    </section>
  );
}

function Box({ label, hint, isDefault, fallback, onDefault, children }: {
  label: string; hint: string; isDefault: boolean; fallback: unknown; onDefault: () => void; children: ReactNode;
}) {
  return (
    <article className={`rounded-lg border bg-white/5 p-3 ${isDefault ? "border-white/10" : "border-amber-300/30"}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-caption font-semibold text-white">{label}</p>
          <p className="mt-0.5 text-caption text-white/55">{hint}</p>
        </div>
        <button type="button" onClick={onDefault} disabled={isDefault} title={`Reset to default (${String(fallback)})`} aria-label={`Reset ${label} to default`}
          className="shrink-0 rounded border border-amber-300/35 bg-amber-500/12 px-1.5 py-0.5 text-caption text-amber-100 hover:bg-amber-500/20 disabled:opacity-40 pointer-coarse:min-h-11">
          Default
        </button>
      </div>
      {children}
    </article>
  );
}

function snap(meta: MoshiFieldMeta, raw: string): number | null {
  let value = Number(raw);
  if (!Number.isFinite(value)) return null;
  if (meta.min != null) value = Math.max(meta.min, value);
  if (meta.max != null) value = Math.min(meta.max, value);
  if (meta.allowed_values?.length) {
    value = meta.allowed_values.reduce((best, c) => (Math.abs(c - value) < Math.abs(best - value) ? c : best));
  }
  // Integer knobs step by whole numbers.
  if (meta.step != null && Number.isInteger(meta.step)) value = Math.round(value);
  return value;
}

function NumberField({ meta, draft, defaults }: { meta: MoshiFieldMeta; draft: SettingsDraft<MoshiSettings>; defaults: MoshiSettings }) {
  const value = draft.draft[meta.key] as number;
  const isDefault = value === defaults[meta.key];
  const onInput = (raw: string) => { const v = snap(meta, raw); if (v !== null) draft.set(meta.key, v); };
  const range = { min: meta.min ?? undefined, max: meta.max ?? undefined, step: meta.step ?? undefined, value };
  return (
    <Box label={meta.label} hint={meta.description} isDefault={isDefault} fallback={defaults[meta.key]} onDefault={() => draft.set(meta.key, defaults[meta.key])}>
      <input type="range" {...range} onChange={(e) => onInput(e.target.value)} aria-label={meta.label}
        className={`mt-2 w-full pointer-coarse:min-h-11 ${isDefault ? "accent-cyan-400" : "accent-amber-400"}`} />
      <div className="mt-1 flex items-center gap-2">
        <input type="number" {...range} onChange={(e) => onInput(e.target.value)} aria-label={`${meta.label} value`} className={`${fieldInput} max-w-24`} />
        <span className="text-caption text-white/55">
          {meta.allowed_values?.length ? `one of ${meta.allowed_values.join(", ")}` : `${meta.min} – ${meta.max}`}
        </span>
      </div>
      <p className="mt-1.5 text-caption text-white/55">Low: {meta.impact_low}</p>
      <p className="text-caption text-white/55">High: {meta.impact_high}</p>
    </Box>
  );
}
