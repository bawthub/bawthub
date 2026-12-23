import type { BotCreateRequest, ModelEndpoint } from "@/app/tools/api";
import { profilePayload } from "./botPayload";
import { missingModel, modelOptional, pickedEndpointUsable } from "./modelRule";
import { toForm } from "./botForm";
import type { BotEditorForm } from "./types";
import { PROMPT_CACHE_TTL_KEY, PROMPT_CACHE_TTLS } from "./promptCacheTtl";

/** A working prompt to start from, so a first bot needs no prompt writing. */
export const STARTER_PROMPT = `You are a friendly, helpful assistant.

- Lead with the answer, in plain language. Keep replies short unless asked for more.
- If a request is unclear, ask one short question.
- If you don't know something, say so instead of guessing.`;

/** A fresh draft never inherits the selected bot's identity, endpoint or overrides. */
export function blankBotDraft(): BotEditorForm {
  return { ...toForm({ slug: "", name: "", system_prompt: STARTER_PROMPT, tags: [] }), history_scope_override: false };
}

/** The bot ID a name suggests; empty when the name has no usable letters. */
export function botSlugFromName(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 64).replace(/-+$/, "");
}

/** The draft's bot ID: the one the user typed, or the name's while they haven't (`null`). */
export function draftSlug(typedSlug: string | null, name: string): string {
  return typedSlug ?? botSlugFromName(name);
}

export type DraftField = "name" | "slug" | "model" | "prompt";

/** Every required field that still needs the user, with the message shown beside it. */
export function draftIssues(slugInput: string, form: BotEditorForm, endpoints: ModelEndpoint[] | undefined): Partial<Record<DraftField, string>> {
  const issues: Partial<Record<DraftField, string>> = {};
  if (!form.name.trim()) issues.name = "Enter a name.";
  if (!/^[a-z][a-z0-9_-]*$/.test(slugInput.trim().toLowerCase())) {
    issues.slug = "Enter an ID that starts with a letter and uses only letters, numbers, - or _.";
  }
  const noModel = missingModel(form);
  if (noModel) issues.model = noModel;
  else if (form.endpoint_id !== null && !pickedEndpointUsable(form, endpoints)) {
    issues.model = "Choose an available, compatible model for this runtime.";
  }
  if (!form.system_prompt.trim()) issues.prompt = "Enter a system prompt.";
  return issues;
}

/** Validate once and serialize the atomic POST body, never PATCH + settings writes. */
export function createDraftPayload(slugInput: string, form: BotEditorForm, endpoints: ModelEndpoint[] | undefined): BotCreateRequest {
  const slug = slugInput.trim().toLowerCase();
  const [issue] = Object.values(draftIssues(slugInput, form, endpoints));
  if (issue) throw new Error(issue);
  const profile = profilePayload(form, null, null, null);
  // An outside-agent identity (external + inactive) may be created with no model.
  const noEndpoint = profile.endpoint_id === null && modelOptional(form);
  if (!profile.name || (typeof profile.endpoint_id !== "number" && !noEndpoint) || !profile.tags) throw new Error("Name, compatible model and tags are required.");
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
