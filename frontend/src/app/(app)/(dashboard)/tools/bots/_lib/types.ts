import type { StoredSettingRow } from "./promptCacheTtl";

export interface BotEditorForm {
  name: string;
  description: string;
  color: string;
  avatar: string;
  default_voice: string;
  /** The live speech model that answers this bot's calls; empty = calls use the normal voice (TASK-4655). */
  live_voice_model: string;
  /** Calls say a short version of what the bot writes, in its own voice (TASK-4751). Only without a live model. */
  narrates_calls: boolean;
  /** The model that writes that short version, as model@account path; empty = the inherited one. */
  narrator_model: string;
  /** The voice the live model speaks with; empty = its own default. Kept while the model is off. */
  live_voice_name: string;
  /** "answer" lets Narrator answer what it can itself; empty = it waits for the bot (TASK-4696). */
  live_voice_answers: string;
  /** "he", "she" or "they": what a Narrator calls this bot after its name; empty = by its voice (TASK-4872). */
  pronoun: string;
  system_prompt: string;
  default_model: string;
  harness: string;
  endpoint_id: number | null;
  /** Claude Code endpoint used for the rest of a turn after a quota failure (TASK-2836). */
  secondary_endpoint_id: number | null;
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
  agent_compact_size: string;
  agent_effort: string;
  agent_max_turns: string;
  agent_subagent_model: string;
  // Per-bot prompt_cache_ttl row (TASK-1636); null = no row, inherit global.
  // A present row of any value (even null or "") shadows global, so presence
  // is kept separately from the value.
  agent_prompt_cache_ttl: StoredSettingRow;
  /** Which model does its background jobs. */
  job_model_source: JobModelSource;
}

export type JobModelSource = "shared" | "own";

export interface PromptRevision {
  id: string;
  timestamp: number;
  prompt: string;
  label: string;
}
