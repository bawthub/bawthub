import type { Dispatch, SetStateAction } from "react";
import { GLOBAL_SETTINGS, runtimeSetting, useConfigSchema, useRuntimeSettings, type SettingsScope } from "@/app/tools/runtimeSettings";
import Link from "@/lib/AppLink";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { memoryNote } from "../../memory/_lib/companionMemory";
import { useCompanionMemory } from "../../memory/_lib/useCompanionMemory";
import ContextSettingEditor, { SettingSwitch } from "../../settings/context/_components/ContextSettingEditor";
import ContextSettingRow, { ManagedValue } from "../../settings/context/_components/ContextSettingRow";
import { sourceLabel } from "../../settings/context/_components/ProvenanceMark";
import { useContextSettingMutations } from "../../settings/context/_components/useContextSettingMutations";
import { CONTEXT_GROUPS, contextSettingLabel } from "../../settings/context/_lib/contextModel";
import type { BotEditorForm } from "../_lib/types";

const SCOPE = CONTEXT_GROUPS.flatMap((group) => group.keys).find((meta) => meta.key === "history_scope")!;
/** What an empty scope means to the backend. */
const EVERYTHING = "inline+summaries";
const STYLE = "companion_style";

/**
 * What a new session carries, and a chat bot's memory and manner. The scope is
 * part of the bot form, so it waits for the page's Save; the rest saves at once.
 */
export function ContextIncludedRows({ slug, form, setForm, botName, isAgent, readOnly = false }: {
  slug: string;
  /** Just the values, for someone who isn't an admin. */
  readOnly?: boolean;
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  botName: string;
  isAgent: boolean;
}) {
  const schema = useConfigSchema().data?.settings.history_scope;
  const globals = useRuntimeSettings(GLOBAL_SETTINGS).data;
  const globalScope = runtimeSetting(globals, "history_scope");
  const own = Boolean(form.history_scope_override);
  const scope = own ? form.history_scope : String(globalScope || schema?.default || EVERYTHING);
  const source = own ? "bot" : globalScope === undefined ? "default" : "global";
  // Chat bots also obey a separate on/off switch, which can be off whatever the
  // scope says. Agents ignore it.
  const switchedOff = !isAgent && scope !== "none"
    && (own ? !form.session_memory_continuity : runtimeSetting(globals, "session_memory_continuity") === false);
  const note = switchedOff
    ? `Nothing carried · turned off ${own ? `for ${botName}` : "in Settings → Context"}`
    : `History ${scope.includes("inline") ? "on" : "off"} · Summaries ${scope.includes("summaries") ? "on" : "off"}`;
  const update = (changes: Partial<BotEditorForm>) => setForm((prev) => (prev ? { ...prev, ...changes } : prev));
  const label = contextSettingLabel(SCOPE, schema?.label);

  return (
    <>
      <ContextSettingRow settingKey="history_scope" kind={readOnly ? "static" : "select"} source={source} botName={botName} label={label} resettable
        note={note}
        help={schema?.help}
        hint={`${sourceLabel(source, botName)} · Default: ${String(schema?.default ?? EVERYTHING)}${readOnly ? "" : " · Saved with Save"}`}
        onReset={own && !readOnly ? () => update({ history_scope_override: false }) : undefined}>
        {readOnly ? <ManagedValue locked={false} value={scope} /> : <ContextSettingEditor meta={SCOPE} value={scope} disabled={false} label={label}
          onCommit={(value) => update({
            history_scope: String(value),
            session_memory_continuity: value !== "none",
            history_scope_override: true,
          })} />}
      </ContextSettingRow>
      {isAgent ? null : <CompanionRows slug={slug} botName={botName} readOnly={readOnly} />}
    </>
  );
}

/** What only chat bots have: memory, switched on its own page, and how they talk. */
function CompanionRows({ slug, botName, readOnly }: { slug: string; botName: string; readOnly: boolean }) {
  const scope: SettingsScope = { type: "bot", slug };
  const schema = useConfigSchema().data?.settings;
  const globals = useRuntimeSettings(GLOBAL_SETTINGS).data;
  const own = useRuntimeSettings(scope).data;
  const memory = useCompanionMemory(slug);
  const now = useMinuteNow();
  const { busyKey, error, save, reset } = useContextSettingMutations(scope);
  const sourceOf = (key: string) => runtimeSetting(own, key) !== undefined ? "bot"
    : runtimeSetting(globals, key) !== undefined ? "global" : "default";
  const style = sourceOf(STYLE);
  const ready = own !== undefined && globals !== undefined;
  const styleOn = (runtimeSetting(own, STYLE) ?? runtimeSetting(globals, STYLE) ?? schema?.[STYLE]?.default) === true;

  return (
    <>
      <ContextSettingRow settingKey="companion_memory" kind="switch" source={sourceOf("companion_memory")} botName={botName} label="Memory" resettable
        note={memory.data ? memoryNote(memory.data, now) : memory.query.error ? "Couldn’t load the memories." : "Loading…"}
        help={schema?.companion_memory?.help} hint="Switched on or off on the Memory page">
        <Link href={`/bots/memory?bot=${encodeURIComponent(slug)}`}
          className="inline-flex min-h-11 items-center whitespace-nowrap text-label text-cyan-200 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300">
          {memory.data ? `${memory.data.status.on ? "On" : "Off"} · ` : ""}Open Memory
        </Link>
      </ContextSettingRow>
      <ContextSettingRow settingKey={STYLE} kind={readOnly ? "static" : "switch"} source={style} botName={botName} label="Talk like a companion" resettable
        note={error ?? `Short, warm replies, and a check-in after something big. Changes how ${botName} talks, not what it remembers.`}
        help={schema?.[STYLE]?.help} hint={`${sourceLabel(style, botName)}${readOnly ? "" : " · Saves at once"}`}
        busy={busyKey === STYLE} resetDisabled={busyKey !== null} onReset={style === "bot" && !readOnly ? () => void reset(STYLE) : undefined}>
        {readOnly ? <ManagedValue locked={false} value={!ready ? "…" : styleOn ? "On" : "Off"} />
          : <SettingSwitch label="Talk like a companion" disabled={!ready || busyKey !== null} on={styleOn}
              onChange={(on) => void save(STYLE, on)} />}
</ContextSettingRow>
    </>
  );
}
