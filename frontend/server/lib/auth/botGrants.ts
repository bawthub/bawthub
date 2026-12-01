/**
 * llm-bawt's grant tag API (TASK-1609), called with the service token:
 *
 *   GET /v1/bot-grants                      → {data: [{tag, bot, granted, granted_by, granted_at, changed}]}
 *   PUT /v1/bot-grants/{tag}/bots/{slug}    {granted, reason, actor} → 200 grant | 403/409 {detail: {code, message}}
 *
 * BawtHub decides who the actor is (routes/bot-grants.ts); llm-bawt records it
 * and decides whether the write is allowed. The bearer transport is
 * llmServiceClient.ts; a failure to reach a usable answer is a
 * GrantsUnavailable with a stable code, and the route answers 503.
 */

import {
  createLlmServiceCall,
  defaultLlmServiceDeps,
  type LlmServiceDeps,
  type ServiceTokenFailure,
} from "./llmServiceClient";

export type GrantsUnavailableCode = ServiceTokenFailure | "grants_unreachable" | "grants_bad_response";

export class GrantsUnavailable extends Error {
  readonly code: GrantsUnavailableCode;
  constructor(code: GrantsUnavailableCode, message: string = code) {
    super(message);
    this.name = "GrantsUnavailable";
    this.code = code;
  }
}

const CODES = {
  unreachable: "grants_unreachable",
  badResponse: "grants_bad_response",
  upstream503: new Set<GrantsUnavailableCode>(["service_token_unconfigured"]),
} as const;

export function createBotGrantsClient(deps: LlmServiceDeps = defaultLlmServiceDeps) {
  const call = createLlmServiceCall<GrantsUnavailableCode>(
    deps, "/bot-grants", CODES, (code, message) => new GrantsUnavailable(code, message));

  return {
    list: () => call("GET", ""),
    set: (tag: string, bot: string, input: { granted: boolean; reason: string; actor: string }) =>
      call("PUT", `/${encodeURIComponent(tag)}/bots/${encodeURIComponent(bot)}`, input),
  };
}

export type BotGrantsClient = ReturnType<typeof createBotGrantsClient>;

export const botGrants = createBotGrantsClient();
