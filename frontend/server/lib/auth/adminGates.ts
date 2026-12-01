/**
 * llm-bawt's operator freeze API (TASK-1233), called with the service token:
 *
 *   GET  /v1/admin/gates                  → {frozen, freezes, max_ttl_seconds}
 *   POST /v1/admin/gates                  {actor, reason, ttl_seconds} → 201 {freeze} | 409 already_frozen
 *   POST /v1/admin/gates/{id}/thaw        {actor, override} → 200 {freeze, released, override} | 403 | 404
 *
 * BawtHub decides who the actor is (routes/system-freeze.ts); llm-bawt only
 * records it. The bearer transport, its timeout and status mapping are
 * llmServiceClient.ts. Every failure to reach a usable answer is a
 * GatesUnavailable with a stable code, and the route answers 503.
 */

import {
  createLlmServiceCall,
  defaultLlmServiceDeps,
  type LlmServiceDeps,
  type LlmServiceReply,
  type ServiceTokenFailure,
} from "./llmServiceClient";

export type GatesUnavailableCode =
  | ServiceTokenFailure
  | "gates_unreachable"
  | "gates_unavailable"
  | "gates_bad_response";

export class GatesUnavailable extends Error {
  readonly code: GatesUnavailableCode;
  constructor(code: GatesUnavailableCode, message: string = code) {
    super(message);
    this.name = "GatesUnavailable";
    this.code = code;
  }
}

export type GatesReply = LlmServiceReply;
export type AdminGatesDeps = LlmServiceDeps;

const CODES = {
  unreachable: "gates_unreachable",
  badResponse: "gates_bad_response",
  upstream503: new Set<GatesUnavailableCode>(["service_token_unconfigured", "gates_unavailable"]),
} as const;

export function createAdminGatesClient(deps: AdminGatesDeps = defaultLlmServiceDeps) {
  const call = createLlmServiceCall<GatesUnavailableCode>(
    deps, "/admin/gates", CODES, (code, message) => new GatesUnavailable(code, message));

  return {
    status: () => call("GET", ""),
    freeze: (input: { actor: string; reason: string; ttlSeconds: number; admitUser?: boolean }) =>
      call("POST", "", {
        actor: input.actor, reason: input.reason, ttl_seconds: input.ttlSeconds,
        // Sent only when set, so an llm-bawt without TASK-1692 still accepts a plain freeze.
        ...(input.admitUser ? { admit_user: true } : {}),
      }),
    thaw: (gateId: number, input: { actor: string; override: boolean }) =>
      call("POST", `/${gateId}/thaw`, { actor: input.actor, override: input.override }),
  };
}

export type AdminGatesClient = ReturnType<typeof createAdminGatesClient>;

export const adminGates = createAdminGatesClient();
