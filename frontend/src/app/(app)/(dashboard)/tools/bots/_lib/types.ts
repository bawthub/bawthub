import type { StoredSettingRow } from "./promptCacheTtl";

export interface BotEditorForm {
  name: string;
  description: string;
  color: string;
  avatar: string;
  default_voice: string;
  system_prompt: string;
  default_model: string;
  harness: string;
  endpoint_id: number | null;
  requires_memory: boolean;
  /** Assigned tag slugs, sorted (TASK-1329). null = unreadable; the picker is
   *  disabled and a save never sends tags. Replaces include_in_global_search. */
  tags: string[] | null;
  voice_optimized: boolean;
  tts_mode: boolean;
  include_summaries: boolean;
  // Session-memory continuity family (TASK-492/493/507) — runtime_settings,
  // applies to chat AND agent. These are the real controls behind "summaries +
  // history on /new"; include_summaries is the inert legacy chat-only flag.
  session_memory_continuity: boolean;
  history_scope: string;
  /** True = this bot overrides session continuity; false = inherit server settings (no bot rows written). */
  history_scope_override?: boolean;
  uses_tools: boolean;
  uses_search: boolean;
  uses_home_assistant: boolean;
  agent_backend: string;
  agent_session_key: string;
  agent_timeout: string;
  agent_effort: string;
  agent_max_turns: string;
  agent_subagent_model: string;
  // Tri-state per-bot override: true = force ON, false = force OFF,
  // null = inherit the global default. Absence of a bot-scope row maps to null.
  agent_global_prompt_enabled: boolean | null;
  // Per-bot prompt_cache_ttl row (TASK-1636); null = no row, inherit global.
  // A present row of any value (even null or "") shadows global, so presence
  // is kept separately from the value.
  agent_prompt_cache_ttl: StoredSettingRow;
}

export interface PromptRevision {
  id: string;
  timestamp: number;
  prompt: string;
  label: string;
}

export interface PromptSnippet {
  id: string;
  label: string;
  body: string;
}
