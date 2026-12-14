import type { ModelAccessPath, ModelEndpoint } from "../tools/api-types";
import { isRouteReady as setupRouteReady } from "../../lib/ui/addModelRoutes";
import { TENANT_AGENT_BACKEND } from "./api";
import type { FirstBotDraft } from "./FirstBotPanel";

export { isRouteReady as setupRouteReady } from "../../lib/ui/addModelRoutes";

/** A model endpoint is bound to its route, not just to its model alias. */
export function selectSetupRoute(draft: FirstBotDraft, accessKey: string): FirstBotDraft {
  if (draft.accessKey === accessKey) return draft;
  return { ...draft, accessKey, endpointId: null, modelKey: "", harness: TENANT_AGENT_BACKEND };
}

export function providerStepIssue(paths: readonly ModelAccessPath[] | null, key: string, error: string | null): string | null {
  if (error) return `Could not check connections: ${error}`;
  if (!paths) return "Checking connections before continuing…";
  if (!paths.some(setupRouteReady)) return "Connect one provider to continue. Other connections are optional.";
  const selected = paths.find((path) => path.key === key);
  if (!selected) return "Choose a ready connection for your bot.";
  if (!setupRouteReady(selected)) return selected.eligibility?.reason ?? selected.connection?.detail ?? "The selected connection needs attention. Reconnect it or choose a ready connection.";
  return null;
}

export function selectedModelIssue(
  endpointId: number | null,
  endpoints: readonly ModelEndpoint[] | undefined,
  paths: readonly ModelAccessPath[] | null,
  error: string | null,
  accessKey = "",
): string | null {
  if (endpointId === null) return "Choose a model for your bot.";
  if (error) return `Could not check the selected model: ${error}`;
  if (!endpoints || !paths) return "Checking the selected model's connection…";
  const endpoint = endpoints.find((row) => row.id === endpointId);
  if (!endpoint) return "This model is no longer available. Choose another model; your bot details are saved.";
  if (accessKey && endpoint.access_path_key !== accessKey) return "Choose a model on the selected connection.";
  if (endpoint.eligibility?.eligible === false) return endpoint.eligibility.reason ?? "The selected model's connection needs attention.";
  const path = paths.find((row) => row.key === endpoint.access_path_key);
  if (!path || !setupRouteReady(path)) return path?.eligibility?.reason ?? path?.connection?.detail ?? "The selected model's connection needs attention.";
  return null;
}

/**
 * One choice per provider connection. A provider can expose several routes
 * (OpenRouter and xAI each have two) behind one credential; Setup asks which
 * connection to use, so it shows that connection once. The representative is
 * the selected route, else the first ready one, else the first.
 */
export function setupConnectionChoices(paths: readonly ModelAccessPath[], selectedKey: string): ModelAccessPath[] {
  const groups = new Map<string, ModelAccessPath[]>();
  for (const path of paths) {
    const id = path.connection?.provider_id || path.key;
    groups.set(id, [...(groups.get(id) ?? []), path]);
  }
  return [...groups.values()].map(
    (group) => group.find((path) => path.key === selectedKey) ?? group.find(setupRouteReady) ?? group[0],
  );
}

// Auth a background (maintenance) job can run on: summaries, titles, recall.
const BACKGROUND_AUTH = new Set(["api-key", "none", "configured"]);

/** True when chat works but only through subscription logins, so background jobs stay off (TASK-3161). */
export function needsBackgroundModel(paths: readonly ModelAccessPath[] | null): boolean {
  if (!paths) return false;
  const ready = paths.filter(setupRouteReady);
  return ready.length > 0 && !ready.some((path) =>
    BACKGROUND_AUTH.has(path.auth_mechanism) && path.billing_mode !== "subscription");
}
