import type { BotProfileDetail } from "@/app/tools/api";
import type { BotEditorForm } from "./types";
import { compactSizeField } from "./compactSize";
import { PROMPT_CACHE_TTL_KEY, storedRow } from "./promptCacheTtl";

export function settingValue(settings: Array<{ key: string; value: unknown }> | undefined, key: string): unknown {
  return settings?.find((item) => item.key === key)?.value;
}

/** The form's agent fields from a stored `agent_backend_config`; empty = not set. */
export function agentConfigFields(config: BotProfileDetail["agent_backend_config"]): Pick<BotEditorForm,
  "agent_session_key" | "agent_effort" | "agent_max_turns" | "agent_subagent_model"> {
  return {
    agent_session_key: text(config?.session_key),
    agent_effort: text(config?.effort),
    agent_max_turns: amount(config?.max_turns),
    agent_subagent_model: text(config?.subagent_model),
  };
}

const text = (value: unknown) => typeof value === "string" ? value : "";
const amount = (value: unknown) => typeof value === "number" ? String(value) : text(value);

/** The turn timeout is a bot setting, not part of a runtime's config, so it survives a runtime switch. */
export const TIMEOUT_KEY = "timeout_seconds";

/** The Timeout field as the setting to store; null = no row, so the bot inherits. Throws on anything else. */
export function timeoutSetting(field: string): number | null {
  const typed = field.trim();
  if (!typed) return null;
  const seconds = Number(typed);
  if (!Number.isSafeInteger(seconds) || seconds < 1) throw new Error("Timeout must be a whole number of seconds, 1 or more.");
  return seconds;
}

export function toForm(
  profile: BotProfileDetail,
  defaultVoice = "",
  botRuntimeSettings?: Array<{ key: string; value: unknown }>
): BotEditorForm {
  const homeAssistantEnabled =
    typeof profile.uses_home_assistant === "boolean"
      ? profile.uses_home_assistant
      : Boolean(profile.use_home_assistant);
  return {
    name: profile.name || "",
    description: profile.description || "",
    color: profile.color || "",
    avatar: profile.avatar || "",
    default_voice: defaultVoice,
    live_voice_model: text(settingValue(botRuntimeSettings, "live_voice_model")),
    narrates_calls: settingValue(botRuntimeSettings, "narrates_calls") === true,
    narrator_model: text(settingValue(botRuntimeSettings, "narrator_model")),
    live_voice_name: text(settingValue(botRuntimeSettings, "live_voice_name")),
    live_voice_answers: settingValue(botRuntimeSettings, "live_voice_answers") === "answer" ? "answer" : "",
    pronoun: text(settingValue(botRuntimeSettings, "pronoun")),
    system_prompt: profile.system_prompt || "",
    default_model: profile.default_model || "",
    harness:
      profile.harness ||
      (profile.agent_backend === "codex"
        ? "codex"
        : profile.agent_backend === "claude-code"
          ? "claude-code"
          : "chat"),
    endpoint_id: profile.endpoint_id ?? null,
    secondary_endpoint_id: profile.secondary_endpoint_id ?? null,
    requires_memory: Boolean(profile.requires_memory),
    tags: Array.isArray(profile.tags) ? [...profile.tags].sort() : null,
    voice_optimized: Boolean(profile.voice_optimized),
    tts_mode: Boolean(profile.tts_mode),
    include_summaries: profile.include_summaries !== false,
    // Registry defaults: continuity ON, scope = inline+summaries. A missing
    // runtime_setting row means "inherit default", so absence → the default.
    session_memory_continuity: settingValue(botRuntimeSettings, "session_memory_continuity") !== false,
    history_scope:
      typeof settingValue(botRuntimeSettings, "history_scope") === "string"
        ? (settingValue(botRuntimeSettings, "history_scope") as string)
        : "inline+summaries",
    // A bot-scope row for either key is an explicit continuity override; none = inherit.
    history_scope_override:
      settingValue(botRuntimeSettings, "history_scope") !== undefined
      || settingValue(botRuntimeSettings, "session_memory_continuity") !== undefined,
    uses_tools: Boolean(profile.uses_tools),
    uses_search: Boolean(profile.uses_search),
    uses_home_assistant: homeAssistantEnabled,
    agent_backend: profile.agent_backend || "default",
    ...agentConfigFields(profile.agent_backend_config),
    agent_timeout: amount(settingValue(botRuntimeSettings, TIMEOUT_KEY)),
    agent_compact_size: compactSizeField(botRuntimeSettings),
    agent_prompt_cache_ttl: storedRow(botRuntimeSettings, PROMPT_CACHE_TTL_KEY),
    job_model_source: settingValue(botRuntimeSettings, "job_model_source") === "own" ? "own" : "shared",
  };
}
