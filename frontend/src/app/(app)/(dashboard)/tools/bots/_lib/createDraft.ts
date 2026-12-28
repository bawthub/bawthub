import type { BotCreateRequest, ModelEndpoint } from "@/app/tools/api";
import { profilePayload } from "./botPayload";
import { missingModel, modelOptional, pickedEndpointUsable } from "./modelRule";
import { COMPACT_SIZE_KEY, compactSizeSetting } from "./compactSize";
import { TIMEOUT_KEY, timeoutSetting, toForm } from "./botForm";
import type { BotEditorForm } from "./types";
import { freeBotSlug, isNewBotSlug, NEW_BOT_SLUG_RULE } from "@/lib/botSlug";
import { PROMPT_CACHE_TTL_KEY, PROMPT_CACHE_TTLS } from "./promptCacheTtl";

/** What a bot created with an empty prompt gets: a general helper. */
export const STARTER_PROMPT = `You are a friendly, helpful assistant.

- Lead with the answer, in plain language. Keep replies short unless asked for more.
- If a request is unclear, ask one short question.
- If you don't know something, say so instead of guessing.`;

/**
 * A fresh draft never inherits the selected bot's identity, endpoint or overrides.
 * Memory, tools and web search start on, because most people want them.
 */
export function blankBotDraft(): BotEditorForm {
  return {
    ...toForm({ slug: "", name: "", system_prompt: "", tags: [], requires_memory: true, uses_tools: true, uses_search: true }),
    history_scope_override: false,
  };
}

/** The draft's bot ID: the one the user typed, or a free one from the name while they haven't (`null`). */
export function draftSlug(typedSlug: string | null, name: string, used: ReadonlySet<string>): string {
  return typedSlug === null ? freeBotSlug(name, used) : typedSlug.trim().toLowerCase();
}

export type DraftField = "name" | "model" | "slug" | "compact" | "timeout";

/** Every field that still needs the user, in the order they appear, with the message shown beside it. */
export function draftIssues(
  typedSlug: string | null,
  form: BotEditorForm,
  endpoints: ModelEndpoint[] | undefined,
  used: ReadonlySet<string>,
): Partial<Record<DraftField, string>> {
  const issues: Partial<Record<DraftField, string>> = {};
  if (!form.name.trim()) issues.name = "Give it a name.";
  if (missingModel(form)) issues.model = "Choose a model.";
  else if (form.endpoint_id !== null && !pickedEndpointUsable(form, endpoints)) {
    issues.model = endpoints ? "This model can't be used right now. Choose another." : "The model list hasn't loaded yet.";
  }
  if (typedSlug !== null) {
    const slug = draftSlug(typedSlug, form.name, used);
    if (!isNewBotSlug(slug)) issues.slug = NEW_BOT_SLUG_RULE;
    else if (used.has(slug)) issues.slug = "Another bot already has this ID.";
  }
  if (form.agent_backend !== "default") {
    try { compactSizeSetting(form.agent_compact_size, endpoints?.find((item) => item.id === form.endpoint_id)); } catch (error) { issues.compact = (error as Error).message; }
    try { timeoutSetting(form.agent_timeout); } catch (error) { issues.timeout = (error as Error).message; }
  }
  return issues;
}

/** Validate once and serialize the atomic POST body, never PATCH + settings writes. */
export function createDraftPayload(
  typedSlug: string | null,
  form: BotEditorForm,
  endpoints: ModelEndpoint[] | undefined,
  used: ReadonlySet<string>,
): BotCreateRequest {
  const slug = draftSlug(typedSlug, form.name, used);
  const [issue] = Object.values(draftIssues(typedSlug, form, endpoints, used));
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
      throw new Error("For a new bot, choose Inherit, 5 minutes or 1 hour for Prompt cache.");
    }
    runtime_settings[PROMPT_CACHE_TTL_KEY] = ttl;
  }
  const timeout = form.agent_backend === "default" ? null : timeoutSetting(form.agent_timeout);
  if (timeout !== null) runtime_settings[TIMEOUT_KEY] = timeout;
  const compactSize = form.agent_backend === "default" ? null
    : compactSizeSetting(form.agent_compact_size, endpoints?.find((item) => item.id === form.endpoint_id));
  if (compactSize !== null) runtime_settings[COMPACT_SIZE_KEY] = compactSize;
  return {
    ...profile, slug, name: profile.name, system_prompt: form.system_prompt.trim() ? form.system_prompt : STARTER_PROMPT,
    endpoint_id: profile.endpoint_id ?? null, tags: profile.tags,
    ...(Object.keys(runtime_settings).length ? { runtime_settings } : {}),
  };
}
