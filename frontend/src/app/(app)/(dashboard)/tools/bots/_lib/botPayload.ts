import type { BotProfileDetail, BotProfilePatch } from "@/app/tools/api";
import { changedTags } from "@/lib/botTags";
import { modelOptional, supportsQuotaFallback } from "./modelRule";
import type { BotEditorForm } from "./types";

/** Runtime/settings save for existing bots; creation also seeds presentation. */
export function profilePayload(
  form: BotEditorForm,
  activeProfile: BotProfileDetail | null,
  baseline: BotEditorForm | null,
  actor: string | null,
): BotProfilePatch {
  // MERGE, don't rebuild: bridges persist session_key/session_model after each
  // turn; rebuilding the config on an unrelated profile save resets live SDK
  // sessions. A runtime switch discards the previous backend's keys instead.
  // A new bot starts without bridge-managed state.
  const agentBackend = form.agent_backend === "default" ? null : form.agent_backend || null;
  let agentBackendConfig: Record<string, unknown> | null = null;
  if (agentBackend) {
    const backendChanged = agentBackend !== (activeProfile?.agent_backend || null);
    agentBackendConfig = backendChanged ? {} : { ...(activeProfile?.agent_backend_config || {}) };
    // default_model is the catalog alias; a raw config.model key is legacy.
    delete agentBackendConfig.model;
    // Claude Code's session_key is bridge-managed (SDK session UUID), while
    // Codex's is editable. Never overwrite a Claude Code session key here.
    if (agentBackend !== "claude-code") {
      const sessionKey = form.agent_session_key.trim();
      if (sessionKey) agentBackendConfig.session_key = sessionKey;
      else delete agentBackendConfig.session_key;
    }
    const timeout = form.agent_timeout.trim();
    if (timeout) agentBackendConfig.timeout_seconds = Number(timeout);
    else delete agentBackendConfig.timeout_seconds;
    if (agentBackend === "claude-code") {
      const effort = form.agent_effort.trim().toLowerCase();
      if (effort) agentBackendConfig.effort = effort;
      else delete agentBackendConfig.effort;
      const maxTurnsTrimmed = form.agent_max_turns.trim();
      const maxTurns = Number(maxTurnsTrimmed);
      if (maxTurnsTrimmed && Number.isFinite(maxTurns) && maxTurns > 0) {
        agentBackendConfig.max_turns = Math.floor(maxTurns);
      } else {
        delete agentBackendConfig.max_turns;
      }
      const subagentModel = form.agent_subagent_model.trim();
      if (subagentModel) agentBackendConfig.subagent_model = subagentModel;
      else delete agentBackendConfig.subagent_model;
    }
  }

  // Existing edits use PATCH, not PUT: a PUT rebuilds the row and resets
  // backend-owned fields the editor doesn't own (e.g. prompt_override_id).
  // Existing bots replace tags only when changed; unreadable tags never become
  // an empty set. Creation must send an explicit full set (including []).
  const tags = activeProfile ? changedTags(form.tags, baseline?.tags ?? null) : form.tags;
  if (!activeProfile && !tags) throw new Error("Bot tags are unavailable. Reload before creating.");
  if (!activeProfile && !form.name.trim()) throw new Error("Enter a bot name before saving.");
  if (form.endpoint_id === null && !modelOptional(form)) throw new Error("Pick a compatible model before saving.");
  return {
    ...(!activeProfile ? {
      name: form.name.trim(),
      description: form.description.trim(),
      color: form.color.trim().toLowerCase() || "magenta",
      avatar: form.avatar.trim() || null,
    } : {}),
    system_prompt: form.system_prompt,
    default_model: form.default_model.trim() || null,
    harness: form.harness,
    endpoint_id: form.endpoint_id,
    // Sent only when the user changed it (or on creation): omission lets the
    // API keep a concurrent tab's pick and clear it on a harness-family change.
    ...(secondaryEdit(form, activeProfile, baseline)),
    requires_memory: form.requires_memory,
    ...(tags && (activeProfile ? baseline?.tags : true)
      ? { tags, ...(activeProfile ? { expected_tags: baseline!.tags! } : {}), ...(actor ? { updated_by: actor } : {}) }
      : {}),
    voice_optimized: form.voice_optimized,
    tts_mode: form.tts_mode,
    include_summaries: form.include_summaries,
    uses_tools: form.uses_tools,
    uses_search: form.uses_search,
    uses_home_assistant: form.uses_home_assistant,
    default_voice: form.default_voice.trim() || null,
    agent_backend: agentBackend,
    agent_backend_config: agentBackendConfig,
  };
}

function secondaryEdit(
  form: BotEditorForm,
  activeProfile: BotProfileDetail | null,
  baseline: BotEditorForm | null,
): { secondary_endpoint_id?: number | null } {
  const capable = supportsQuotaFallback(form.harness) && form.secondary_endpoint_id !== form.endpoint_id;
  const value = capable ? form.secondary_endpoint_id : null;
  if (!activeProfile) return { secondary_endpoint_id: value };
  // The primary moved onto the stored fallback: clear it in the same save,
  // since the API rejects a fallback equal to the primary.
  if (form.secondary_endpoint_id != null && form.secondary_endpoint_id === form.endpoint_id) {
    return { secondary_endpoint_id: null };
  }
  if (form.secondary_endpoint_id === (baseline?.secondary_endpoint_id ?? null)) return {};
  return { secondary_endpoint_id: value };
}
