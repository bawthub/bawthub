import type { ModelEndpoint } from "@/app/tools/api";
import { endpointScopeFor, harnessForPick, isSelectable, runtimeLabel } from "@/lib/ui/endpointOptions";
import type { BotEditorForm } from "./types";

/** Harnesses whose quota failures can fall back to a Claude Code secondary (TASK-2836). */
export function supportsQuotaFallback(harness: string | null | undefined): boolean {
  return ["claude-code", "claude-proxy", "codex"].includes((harness ?? "").trim().toLowerCase());
}

/**
 * The one "bot needs a model" rule (TASK-2228). Every runtime, chat included,
 * runs a catalog endpoint, so create, edit and the configuration hint all
 * refuse a form without one. Returns the message to show, or null.
 */
export function missingModel(form: Pick<BotEditorForm, "agent_backend" | "endpoint_id">): string | null {
  if (form.endpoint_id !== null) return null;
  return `Pick a compatible model for ${runtimeLabel(form.agent_backend)} before saving.`;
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
