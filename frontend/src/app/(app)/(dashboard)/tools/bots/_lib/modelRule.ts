import type { ModelEndpoint } from "@/app/tools/api";
import { endpointScopeFor, harnessForPick, isSelectable, runtimeLabel } from "@/app/models/endpointOptions";
import type { BotEditorForm } from "./types";

/**
 * Harnesses whose quota failures can fall back to a Claude Code secondary
 * (TASK-2836). Not claude-proxy: its turns go to another provider, and the
 * bridge never moves a conversation between providers (TASK-4797).
 */
export function supportsQuotaFallback(harness: string | null | undefined): boolean {
  return ["claude-code", "codex"].includes((harness ?? "").trim().toLowerCase());
}

/**
 * The fallback row: hidden where nothing could take over, except to say so
 * beside one that is already saved.
 */
export function fallbackRow(form: Pick<BotEditorForm, "harness" | "secondary_endpoint_id">): { shown: boolean; problem: string | null } {
  const capable = supportsQuotaFallback(form.harness);
  const stuck = !capable && form.secondary_endpoint_id !== null;
  return {
    shown: capable || stuck,
    problem: stuck ? "Can't take over: the main model doesn't run at Anthropic, and a Claude Code conversation can't move between providers." : null,
  };
}

/**
 * A bot tagged both external and inactive is only the sender identity for
 * outside callers; it never runs, so it needs no model (TASK-3185). Mirrors
 * llm-bawt's bot save rule.
 */
export function modelOptional(form: Pick<BotEditorForm, "tags">): boolean {
  const tags = form.tags ?? [];
  return tags.includes("external") && tags.includes("inactive");
}

/**
 * The one "bot needs a model" rule (TASK-2228). Every runtime, chat included,
 * runs a catalog endpoint, so create, edit and the configuration hint all
 * refuse a form without one, except an outside-agent identity
 * (modelOptional). Returns the message to show, or null.
 */
export function missingModel(form: Pick<BotEditorForm, "agent_backend" | "endpoint_id" | "tags">): string | null {
  if (form.endpoint_id !== null || modelOptional(form)) return null;
  return `Choose a model for ${runtimeLabel(form.agent_backend)} before saving.`;
}

/**
 * Whether the picked endpoint is available and matches the form's runtime,
 * model and harness. Needs the loaded endpoint list, so a missing list fails.
 */
export function pickedEndpointUsable(
  form: Pick<BotEditorForm, "agent_backend" | "endpoint_id" | "default_model" | "harness">,
  endpoints: ModelEndpoint[] | undefined,
): boolean {
  const endpoint = endpoints?.find((entry) => entry.id === form.endpoint_id);
  return !!endpoint && isSelectable(endpoint)
    && endpoint.model_key === (form.default_model.trim() || null)
    && harnessForPick(endpoint, endpointScopeFor(form.agent_backend)) === form.harness;
}
