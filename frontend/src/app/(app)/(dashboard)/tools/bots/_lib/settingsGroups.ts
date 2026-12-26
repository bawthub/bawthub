import { type BotProfileDetail, type BotSettingsConfig } from "@/app/tools/api";

/** The bot's own numeric limits, grouped for the read-only card on the Model view. */
export function settingsGroups(settings: BotProfileDetail["settings"] | undefined) {
  const s = settings as BotSettingsConfig | undefined;
  if (!s) return [];

  const context: Array<{ key: string; value: unknown }> = [];
  const history: Array<{ key: string; value: unknown }> = [];
  const summarization: Array<{ key: string; value: unknown }> = [];
  const memory: Array<{ key: string; value: unknown }> = [];

  if (s.max_context_tokens != null) context.push({ key: "max_context_tokens", value: s.max_context_tokens });
  if (s.max_output_tokens != null) context.push({ key: "max_output_tokens", value: s.max_output_tokens });

  if (s.history_duration_seconds != null) history.push({ key: "history_duration_seconds", value: s.history_duration_seconds });
  if (s.history_bridge_messages != null) history.push({ key: "history_bridge_messages", value: s.history_bridge_messages });

  if (s.summarization_session_gap_seconds != null) summarization.push({ key: "summarization_session_gap_seconds", value: s.summarization_session_gap_seconds });
  if (s.summarization_min_messages != null) summarization.push({ key: "summarization_min_messages", value: s.summarization_min_messages });
  if (s.summarization_max_in_context != null) summarization.push({ key: "summarization_max_in_context", value: s.summarization_max_in_context });
  if (s.summarization_compact_context != null) summarization.push({ key: "summarization_compact_context", value: s.summarization_compact_context });

  if (s.memory_n_results != null) memory.push({ key: "memory_n_results", value: s.memory_n_results });
  if (s.memory_protected_recent_turns != null) memory.push({ key: "memory_protected_recent_turns", value: s.memory_protected_recent_turns });
  if (s.memory_min_relevance != null) memory.push({ key: "memory_min_relevance", value: s.memory_min_relevance });
  if (s.memory_dedup_similarity != null) memory.push({ key: "memory_dedup_similarity", value: s.memory_dedup_similarity });

  return [
    { title: "Context", entries: context },
    { title: "History", entries: history },
    { title: "Summarization", entries: summarization },
    { title: "Memory", entries: memory },
  ].filter((g) => g.entries.length > 0);
}
