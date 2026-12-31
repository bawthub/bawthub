/**
 * llm-bawt's pages handed to a user (TASK-4620), called with the service token:
 *
 *   GET  /v1/admin/page-handoffs/:id/live?actor=       → the page, as an event stream
 *   POST /v1/admin/page-handoffs/:id/input {actor, events}
 *   POST /v1/admin/page-handoffs/:id/end {actor, state}
 *
 * `actor` is the signed-in person; llm-bawt answers 404 unless their bot asked,
 * and 410 once the page is over. Never log what is sent: it is what they typed.
 */

import type { Context } from "hono";
import { llmFetch } from "../llmFetch";
import {
  createLlmServiceCall, defaultLlmServiceDeps, serviceBearer, type LlmServiceDeps, type ServiceTokenFailure,
} from "./llmServiceClient";

export type PageHandoffCode = ServiceTokenFailure | "page_handoff_unreachable" | "page_handoff_bad_response";

export class PageHandoffUnavailable extends Error {
  constructor(readonly code: PageHandoffCode, message: string = code) {
    super(message);
    this.name = "PageHandoffUnavailable";
  }
}

const PREFIX = "/admin/page-handoffs";
const START_TIMEOUT_MS = 10_000;
const CODES = {
  unreachable: "page_handoff_unreachable",
  badResponse: "page_handoff_bad_response",
  upstream503: new Set<PageHandoffCode>(["service_token_unconfigured"]),
} as const;
const fail = (code: PageHandoffCode, message?: string) => new PageHandoffUnavailable(code, message);

export function createPageHandoffClient(deps: LlmServiceDeps = defaultLlmServiceDeps) {
  const call = createLlmServiceCall<PageHandoffCode>(deps, PREFIX, CODES, fail);
  return {
    /** Ends when the browser leaves. */
    live: async (c: Context, id: string, actor: string): Promise<Response> => {
      const Authorization = `Bearer ${serviceBearer(deps, fail)}`;
      try {
        return await llmFetch(c, `${await deps.baseUrl()}/v1${PREFIX}/${id}/live?actor=${encodeURIComponent(actor)}`, {
          fetchImpl: deps.fetch, startTimeoutMs: START_TIMEOUT_MS, headers: { Authorization },
        });
      } catch (err) {
        throw fail("page_handoff_unreachable", err instanceof Error ? err.message : String(err));
      }
    },
    input: (id: string, actor: string, events: unknown[]) => call("POST", `/${id}/input`, { actor, events }),
    end: (id: string, actor: string, state: "done" | "cancelled") => call("POST", `/${id}/end`, { actor, state }),
  };
}

export type PageHandoffClient = ReturnType<typeof createPageHandoffClient>;

export const pageHandoffClient = createPageHandoffClient();
