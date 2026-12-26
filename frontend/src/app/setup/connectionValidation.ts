import type { ModelAccessPath, ModelEndpoint } from "@/lib/api-types";
import { isRouteReady as setupRouteReady } from "../models/addModelRoutes";
import { TENANT_AGENT_BACKEND } from "./api";
import type { FirstBotDraft } from "./FirstBotPanel";

export { isRouteReady as setupRouteReady } from "../models/addModelRoutes";

/** A model endpoint is bound to its route, not just to its model alias. */
export function selectSetupRoute(draft: FirstBotDraft, accessKey: string): FirstBotDraft {
  if (draft.accessKey === accessKey) return draft;
  return { ...draft, accessKey, endpointId: null, modelKey: "", harness: TENANT_AGENT_BACKEND };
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
