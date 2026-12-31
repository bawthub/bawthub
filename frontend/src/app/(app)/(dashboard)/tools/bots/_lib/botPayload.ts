import type { BotProfileDetail, BotProfilePatch } from "@/app/tools/api";
import { UNSET_BOT_COLOR } from "@/lib/botColorUtils";
import { changedTags } from "@/lib/botTags";
import { modelOptional } from "./modelRule";
import type { BotEditorForm } from "./types";

const backendOf = (form: BotEditorForm): string | null =>
  form.agent_backend === "default" ? null : form.agent_backend || null;

/** One model pick writes these together, so a change to any of them sends all. */
const MODEL_FIELDS = ["default_model", "harness", "endpoint_id", "agent_backend"] as const;

/**
 * The bot PATCH (or the full profile, for a new bot). An edit sends only what
 * differs from `baseline`, the form as it was loaded: a prompt or model changed
 * meanwhile from chat or another device must survive this save. `current` is the
 * profile as the server has it now, read just before saving, because
 * agent_backend_config is replaced whole.
 */
export function profilePayload(
  form: BotEditorForm,
  current: BotProfileDetail | null,
  baseline: BotEditorForm | null,
  actor: string | null,
): BotProfilePatch {
  // Existing bots replace tags only when changed; unreadable tags never become
  // an empty set. Creation must send an explicit full set (including []).
  const tags = current ? changedTags(form.tags, baseline?.tags ?? null) : form.tags;
  if (!current && !tags) throw new Error("Bot tags are unavailable. Reload before creating.");
  if (!current && !form.name.trim()) throw new Error("Enter a bot name before saving.");
  if (form.endpoint_id === null && !modelOptional(form)) throw new Error("Pick a compatible model before saving.");

  const settings = settingFields(form);
  const saved = current && baseline ? settingFields(baseline) : null;
  if (saved) {
    const modelChanged = MODEL_FIELDS.some((key) => settings[key] !== saved[key]);
    for (const key of Object.keys(settings) as Array<keyof typeof settings>) {
      const changed = (MODEL_FIELDS as readonly string[]).includes(key) ? modelChanged : settings[key] !== saved[key];
      if (!changed) delete settings[key];
    }
  }
  return {
    ...(!current ? {
      name: form.name.trim(),
      description: form.description.trim(),
      color: form.color.trim().toLowerCase() || UNSET_BOT_COLOR,
      avatar: form.avatar.trim() || null,
    } : {}),
    ...settings,
    ...backendConfigEdit(form, current, saved ? baseline : null),
    // Sent only when the user changed it (or on creation): omission lets the
    // API keep a concurrent tab's pick and clear it on a harness-family change.
    ...(secondaryEdit(form, current, baseline)),
    ...(tags && (current ? baseline?.tags : true)
      ? { tags, ...(current ? { expected_tags: baseline!.tags! } : {}), ...(actor ? { updated_by: actor } : {}) }
      : {}),
  };
}

/** The form's plain profile fields as the API stores them. */
function settingFields(form: BotEditorForm) {
  const fields: Pick<BotProfilePatch,
    | "system_prompt" | "default_model" | "harness" | "endpoint_id" | "requires_memory"
    | "voice_optimized" | "tts_mode" | "include_summaries" | "uses_tools" | "uses_search"
    | "uses_home_assistant" | "default_voice" | "agent_backend"> = {
    system_prompt: form.system_prompt,
    default_model: form.default_model.trim() || null,
    harness: form.harness,
    endpoint_id: form.endpoint_id,
    requires_memory: form.requires_memory,
    voice_optimized: form.voice_optimized,
    tts_mode: form.tts_mode,
    include_summaries: form.include_summaries,
    uses_tools: form.uses_tools,
    uses_search: form.uses_search,
    uses_home_assistant: form.uses_home_assistant,
    default_voice: form.default_voice.trim() || null,
    agent_backend: backendOf(form),
  };
  return fields;
}

/**
 * MERGE, don't rebuild: bridges persist session_key/session_model after each
 * turn; rebuilding the config on an unrelated save resets live SDK sessions.
 * Only a runtime switch discards the previous backend's keys, and a new bot
 * starts without bridge-managed state.
 */
function backendConfigEdit(
  form: BotEditorForm,
  current: BotProfileDetail | null,
  baseline: BotEditorForm | null,
): { agent_backend_config?: Record<string, unknown> | null } {
  const switched = !baseline || backendOf(form) !== backendOf(baseline);
  const backend = switched ? backendOf(form) : current?.agent_backend || null;
  if (!backend) return switched ? { agent_backend_config: null } : {};

  const values: Record<string, unknown> = {};
  const edit = (field: keyof BotEditorForm, key: string, value: unknown) => {
    if (switched || form[field] !== baseline?.[field]) values[key] = value;
  };
  const claudeCode = backend === "claude-code";
  // Claude Code's session_key is bridge-managed (SDK session UUID), while
  // Codex's is editable. Never overwrite a Claude Code session key here.
  if (!claudeCode) edit("agent_session_key", "session_key", form.agent_session_key.trim() || undefined);
  if (claudeCode) {
    edit("agent_effort", "effort", form.agent_effort.trim().toLowerCase() || undefined);
    const maxTurns = Number(form.agent_max_turns.trim());
    edit("agent_max_turns", "max_turns", Number.isFinite(maxTurns) && maxTurns > 0 ? Math.floor(maxTurns) : undefined);
    edit("agent_subagent_model", "subagent_model", form.agent_subagent_model.trim() || undefined);
  }
  if (!switched && Object.keys(values).length === 0) return {};

  const sameBackend = backend === (current?.agent_backend || null);
  const config: Record<string, unknown> = { ...(sameBackend ? current?.agent_backend_config : {}), ...values };
  // default_model is the catalog alias; a raw config.model key is legacy.
  delete config.model;
  // An emptied field removes its key.
  for (const key of Object.keys(config)) if (config[key] === undefined) delete config[key];
  return { agent_backend_config: config };
}

function secondaryEdit(
  form: BotEditorForm,
  activeProfile: BotProfileDetail | null,
  baseline: BotEditorForm | null,
): { secondary_endpoint_id?: number | null } {
  // Saved as shown, even where the main model keeps it from taking over: it
  // works again once the main model is one it can stand in for.
  const value = backendOf(form) && form.secondary_endpoint_id !== form.endpoint_id ? form.secondary_endpoint_id : null;
  if (!activeProfile) return { secondary_endpoint_id: value };
  // The primary moved onto the stored fallback: clear it in the same save,
  // since the API rejects a fallback equal to the primary.
  if (form.secondary_endpoint_id != null && form.secondary_endpoint_id === form.endpoint_id) {
    return { secondary_endpoint_id: null };
  }
  // A runtime switch makes the API drop an omitted fallback, so always name it then.
  const switched = !!baseline && backendOf(form) !== backendOf(baseline);
  if (!switched && form.secondary_endpoint_id === (baseline?.secondary_endpoint_id ?? null)) return {};
  return { secondary_endpoint_id: value };
}
