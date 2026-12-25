import type { Dispatch, SetStateAction } from "react";
import { GLOBAL_SETTINGS, runtimeSetting, useConfigSchema, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import ContextSettingEditor, { SettingSwitch } from "../../settings/context/_components/ContextSettingEditor";
import ContextSettingRow from "../../settings/context/_components/ContextSettingRow";
import { sourceLabel } from "../../settings/context/_components/ProvenanceMark";
import { CONTEXT_GROUPS, contextSettingLabel } from "../../settings/context/_lib/contextModel";
import type { BotEditorForm } from "../_lib/types";

const SCOPE = CONTEXT_GROUPS.flatMap((group) => group.keys).find((meta) => meta.key === "history_scope")!;
/** What an empty scope means to the backend. */
const EVERYTHING = "inline+summaries";

/**
 * What a new session carries, and long-term memory. Unlike the other context
 * rows these are part of the bot form, so they wait for the page's Save.
 */
export function ContextIncludedRows({ form, setForm, botName, isAgent }: {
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
      <ContextSettingRow settingKey="history_scope" kind="select" source={source} botName={botName} label={label} resettable
        note={note}
        help={schema?.help}
        hint={`${sourceLabel(source, botName)} · Default: ${String(schema?.default ?? EVERYTHING)} · Saved with Save`}
        onReset={own ? () => update({ history_scope_override: false }) : undefined}>
        <ContextSettingEditor meta={SCOPE} value={scope} disabled={false} label={label}
          onCommit={(value) => update({
            history_scope: String(value),
            session_memory_continuity: value !== "none",
            history_scope_override: true,
          })} />
      </ContextSettingRow>
      <ContextSettingRow settingKey="requires_memory" kind="switch" source="bot" botName={botName} label="Long-term memory" resettable
        help={`Let ${botName} use long-term memory. This is a bot profile setting.`} hint="Saved with Save">
        <SettingSwitch label="Long-term memory" on={form.requires_memory} onChange={(on) => update({ requires_memory: on })} />
      </ContextSettingRow>
    </>
  );
}
