import type { BotCreateRequest, ModelEndpoint } from "@/app/tools/api";
import { profilePayload } from "./botPayload";
import { missingModel, modelOptional, pickedEndpointUsable } from "./modelRule";
import { toForm } from "./botForm";
import type { BotEditorForm } from "./types";
import { PROMPT_CACHE_TTL_KEY, PROMPT_CACHE_TTLS } from "./promptCacheTtl";

/** A fresh draft never inherits the selected bot's identity, endpoint or overrides. */
export function blankBotDraft(): BotEditorForm {
  return { ...toForm({ slug: "", name: "", system_prompt: "", tags: [] }), history_scope_override: false };
}

/** Validate once and serialize the atomic POST body, never PATCH + settings writes. */
export function createDraftPayload(slugInput: string, form: BotEditorForm, endpoints: ModelEndpoint[] | undefined): BotCreateRequest {
  const slug = slugInput.trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]*$/.test(slug)) throw new Error("Use a slug beginning with a letter, followed by letters, numbers, _ or -.");
  const noModel = missingModel(form);
  if (noModel) throw new Error(noModel);
  const profile = profilePayload(form, null, null, null);
  // An outside-agent identity (external + inactive) may be created with no model.
  const noEndpoint = profile.endpoint_id === null && modelOptional(form);
  if (!profile.name || (typeof profile.endpoint_id !== "number" && !noEndpoint) || !profile.tags) throw new Error("Name, compatible model and tags are required.");
  if (!form.system_prompt.trim()) throw new Error("Enter a system prompt before creating.");
  if (!noEndpoint && !pickedEndpointUsable(form, endpoints)) throw new Error("Choose an available, compatible model for this runtime.");
  const runtime_settings: Record<string, unknown> = {};
  if (form.history_scope_override) {
    runtime_settings.history_scope = form.history_scope;
    // The server also derives this mirror; never send conflicting values.
    runtime_settings.session_memory_continuity = form.history_scope !== "none";
  }
  if (form.agent_prompt_cache_ttl !== null && form.agent_backend === "claude-code") {
    const ttl = form.agent_prompt_cache_ttl.value;
    if (typeof ttl !== "string" || !(PROMPT_CACHE_TTLS as readonly string[]).includes(ttl)) {
      throw new Error("For a new bot, choose Inherit, 5m or 1h for Prompt Cache TTL.");
    }
    runtime_settings[PROMPT_CACHE_TTL_KEY] = ttl;
  }
  return {
    ...profile, slug, name: profile.name, system_prompt: form.system_prompt,
    endpoint_id: profile.endpoint_id ?? null, tags: profile.tags,
    ...(Object.keys(runtime_settings).length ? { runtime_settings } : {}),
  };
}
