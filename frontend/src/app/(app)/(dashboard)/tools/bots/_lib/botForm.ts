import type { BotProfileDetail } from "@/app/tools/api";
import type { BotEditorForm } from "./types";
import { PROMPT_CACHE_TTL_KEY, storedRow } from "./promptCacheTtl";

export function settingValue(settings: Array<{ key: string; value: unknown }> | undefined, key: string): unknown {
  return settings?.find((item) => item.key === key)?.value;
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
  const agentConfig = profile.agent_backend_config || {};
  const agentSessionKey = typeof agentConfig.session_key === "string" ? agentConfig.session_key : "";
  const agentTimeout = typeof agentConfig.timeout_seconds === "number" || typeof agentConfig.timeout_seconds === "string"
    ? String(agentConfig.timeout_seconds)
    : "";
  // claude-code-bridge SDK tuning (forwarded to ClaudeAgentOptions).
  // effort caps thinking depth; max_turns caps the autonomous loop length.
  // Both ignored by the codex backend — left blank there.
  const agentEffort = typeof agentConfig.effort === "string" ? agentConfig.effort : "";
  const agentMaxTurns = typeof agentConfig.max_turns === "number" || typeof agentConfig.max_turns === "string"
    ? String(agentConfig.max_turns)
    : "";
  // TASK-546: subagent_model for proxy-routed bots (background Haiku calls
  // + Agent tool subagents). Stored in agent_backend_config alongside
  // effort/max_turns.
  const agentSubagentModel = typeof agentConfig.subagent_model === "string" ? agentConfig.subagent_model : "";

  return {
    name: profile.name || "",
    description: profile.description || "",
    color: profile.color || "",
    avatar: profile.avatar || "",
    default_voice: defaultVoice,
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
    agent_session_key: agentSessionKey,
    agent_timeout: agentTimeout,
    agent_effort: agentEffort,
    agent_max_turns: agentMaxTurns,
    agent_subagent_model: agentSubagentModel,
    // Tri-state: a present bot-scope row is an explicit true/false override;
    // absence is null = inherit the global default. Kept raw (not collapsed to
    // the effective value) so the UI can offer Inherit as a first-class choice.
    agent_global_prompt_enabled:
      settingValue(botRuntimeSettings, "agent_global_prompt_enabled") === undefined
        ? null
        : Boolean(settingValue(botRuntimeSettings, "agent_global_prompt_enabled")),
    agent_prompt_cache_ttl: storedRow(botRuntimeSettings, PROMPT_CACHE_TTL_KEY),
  };
}
