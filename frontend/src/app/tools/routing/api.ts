import type { ModelEndpoint } from "@/app/tools/api-types";
import type { ModelRecord } from "@/lib/useModels";

export type RoutingSessionPolicy = "continue" | "reset_retain_history" | "reset_without_history";
export interface RoutingCandidate {
  bot_id: string;
  enabled: boolean;
  configurable: boolean;
  eligible: boolean;
  available: boolean;
  last_message_at: string | null;
  pending_routes: number;
  exclusion_reasons: string[];
  model_endpoint_id?: number | null;
  model_ref?: string | null;
}
export interface RoutingConfig { candidates: RoutingCandidate[] }
export interface RoutingPreviewInput {
  candidate_bot_ids?: string[] | null;
  model_endpoint_id?: number | null;
  session_policy?: RoutingSessionPolicy;
  scope?: "personal" | "schedule";
}
export interface RoutingPreview extends RoutingConfig {
  selected_bot_id?: string | null;
  model_endpoint_id?: number | null;
  reason: string;
  state: "selected" | "not_routed";
}
export const routingKey = (user: string) => ["message-routing", user] as const;
export function routingUrl(user: string, path: string) {
  return `/api/chat/proxy/v1/message-routing${path}?${new URLSearchParams({ user_id: user })}`;
}
export async function routingRequest<T>(user: string, path: string, options: RequestInit = {}): Promise<T> {
  if (!user) throw new Error("Select a user before managing auto-routing.");
  const response = await fetch(routingUrl(user, path), {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload?.detail ?? payload?.error;
    const message = typeof detail === "string" ? detail : Array.isArray(detail)
      ? detail.map((item: { msg?: string }) => item.msg ?? "Invalid request").join("; ")
      : `Auto-routing unavailable (${response.status}).`;
    throw new Error(message);
  }
  return payload as T;
}
export function routingPreview(user: string, input: RoutingPreviewInput, signal?: AbortSignal) {
  return routingRequest<RoutingPreview>(user, "/preview", {
    method: "POST", signal, body: JSON.stringify({ ...input, user_id: user }),
  });
}
export function setRoutingEligibility(user: string, bot: string, enabled: boolean) {
  return routingRequest<unknown>(user, "/config", {
    method: "PUT", body: JSON.stringify({ user_id: user, bot_id: bot, enabled }),
  });
}
/** How a model setting is stored: the model, pinned to one connection. */
export const endpointRef = (endpoint: Pick<ModelEndpoint, "model_key" | "access_path_key">) => `${endpoint.model_key}@${endpoint.access_path_key}`;
export function routingModels(endpoints: ModelEndpoint[]): ModelRecord[] {
  return endpoints.map((endpoint) => ({
    id: endpointRef(endpoint), type: endpoint.legacy_type,
    model_id: endpoint.upstream_model_id || endpoint.model_key,
    description: endpoint.display_name, provider_hint: endpoint.access_vendor,
  }));
}
export function selectedEndpointId(ref: string | null, endpoints: ModelEndpoint[]): number | null {
  if (!ref) return null;
  const exact = endpoints.find((endpoint) => endpointRef(endpoint) === ref);
  if (exact) return exact.id;
  // Legacy schedule aliases are safe only when they identify one route.
  const matches = endpoints.filter((endpoint) => endpoint.model_key === ref);
  return matches.length === 1 ? matches[0].id : null;
}
export function candidateActivity(candidate: RoutingCandidate, now = Date.now()): string {
  if (!candidate.eligible && candidate.exclusion_reasons.length) return candidate.exclusion_reasons.join(" · ").replaceAll("_", " ");
  if (!candidate.last_message_at) return "No previous messages";
  const time = Date.parse(candidate.last_message_at);
  if (!Number.isFinite(time)) return "Last message unknown";
  const minutes = Math.max(0, Math.floor((now - time) / 60000));
  if (minutes < 1) return "Last message just now";
  if (minutes < 60) return `Last message ${minutes}m ago`;
  if (minutes < 1440) return `Last message ${Math.floor(minutes / 60)}h ago`;
  return `Last message ${Math.floor(minutes / 1440)}d ago`;
}
