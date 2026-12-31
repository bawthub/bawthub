/**
 * llm-bawt's computer access switch (TASK-4073), called with the service token:
 *
 *   GET  /v1/admin/computer-access                          → {allowed, changed_at, changed_by, decided, requests, host}
 *   PUT  /v1/admin/computer-access {allowed, actor}         → the same, without host
 *   POST /v1/admin/computer-access/dismiss {turn_id, actor} → that, and {dismissed}
 *
 * llm-bawt admits only this bearer, never a bot's turn. BawtHub decides who may
 * ask (routes/computer-access.ts). Keep it out of the proxied LLM_RULES bearer
 * lists: a bot let in to admin routes must not reach it.
 */

import { createLlmServiceCall, defaultLlmServiceDeps, type LlmServiceDeps, type ServiceTokenFailure } from "./llmServiceClient";

export type ComputerAccessCode = ServiceTokenFailure | "computer_access_unreachable" | "computer_access_bad_response";

export class ComputerAccessUnavailable extends Error {
  constructor(readonly code: ComputerAccessCode, message: string = code) {
    super(message);
    this.name = "ComputerAccessUnavailable";
  }
}

const CODES = {
  unreachable: "computer_access_unreachable",
  badResponse: "computer_access_bad_response",
  upstream503: new Set<ComputerAccessCode>(["service_token_unconfigured"]),
} as const;

export function createComputerAccessClient(deps: LlmServiceDeps = defaultLlmServiceDeps) {
  const call = createLlmServiceCall<ComputerAccessCode>(
    deps, "/admin/computer-access", CODES, (code, message) => new ComputerAccessUnavailable(code, message));
  return {
    read: () => call("GET", ""),
    set: (allowed: boolean, actor: string) => call("PUT", "", { allowed, actor }),
    dismiss: (turnId: string, actor: string) => call("POST", "/dismiss", { turn_id: turnId, actor }),
  };
}

export type ComputerAccessClient = ReturnType<typeof createComputerAccessClient>;

export const computerAccessClient = createComputerAccessClient();
