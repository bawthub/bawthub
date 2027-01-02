/**
 * llm-bawt's half of "Delete my account" (TASK-4766), called with the service
 * token so no bot can reach it:
 *
 *   POST   /v1/people/{id}/erase {keep_assets} → {erased: true}
 *   DELETE /v1/integrations/{id}               → {disconnected}
 *
 * Every failure says whether anything may already be gone (`began`), because
 * the screen must never claim "nothing was deleted" when it can't know.
 */

import { isRecord } from "../systemRoutes";
import { createLlmServiceCall, defaultLlmServiceDeps, type LlmServiceDeps, type ServiceTokenFailure } from "./llmServiceClient";

const ERASE_TIMEOUT_MS = 90_000;
const DISCONNECT_TIMEOUT_MS = 20_000;

/** Accounts connected for the whole install that hold a person's mail, calendar or Google data. */
export const PERSONAL_CONNECTIONS = ["email", "calendar", "gmail", "google-keep", "youtube"] as const;

export type ErasureCode = ServiceTokenFailure | "erase_unreachable" | "erase_timeout" | "erase_bad_response" | "erase_refused" | "erase_incomplete" | "erase_unsupported" | "disconnect_failed";

export class ErasureFailed extends Error {
  constructor(
    readonly code: ErasureCode,
    /** llm-bawt may have deleted something before it failed. */
    readonly began: boolean,
    message: string = code,
    /** What to tell the person, when llm-bawt said it in plain words. */
    readonly reason?: string,
  ) {
    super(message);
    this.name = "ErasureFailed";
  }
}

/** No answer, or a broken one: it may have run. A refused token never did. */
const MAY_HAVE_RUN = new Set<ErasureCode>(["erase_unreachable", "erase_timeout", "erase_bad_response"]);

export function createPersonErasureClient(deps: LlmServiceDeps = defaultLlmServiceDeps) {
  const client = (timeoutMs: number) => createLlmServiceCall<ErasureCode>(deps, "", {
    unreachable: "erase_unreachable",
    timeout: "erase_timeout",
    badResponse: "erase_bad_response",
    upstream503: new Set<ErasureCode>(["service_token_unconfigured"]),
  }, (code, message) => new ErasureFailed(code, MAY_HAVE_RUN.has(code), message), {
    timeoutMs, handledStatuses: new Set([500, 503]),
  });
  const erase = client(ERASE_TIMEOUT_MS);
  const disconnect = client(DISCONNECT_TIMEOUT_MS);

  return {
    /** Everything llm-bawt keeps about this person. Safe to call again. */
    async erase(entityId: string, keepAssets: string[]): Promise<void> {
      const { status, body } = await erase("POST", `/people/${encodeURIComponent(entityId)}/erase`, { keep_assets: keepAssets });
      if (status === 200 && isRecord(body) && body.erased === true) return;
      const detail = isRecord(body) && isRecord(body.detail) ? body.detail : {};
      const message = `HTTP ${status} ${String(detail.code ?? "")}`.trim();
      if (status === 409) {
        throw new ErasureFailed("erase_refused", false, message, typeof detail.message === "string" ? detail.message : undefined);
      }
      if (status === 404) throw new ErasureFailed("erase_unsupported", false, message);
      // 503 and 422 are answered before anything is deleted.
      if (status === 503 || status === 422) throw new ErasureFailed("erase_unreachable", false, message);
      throw new ErasureFailed("erase_incomplete", true, message);
    },
    /** True when something was connected and no longer is. */
    async disconnect(integration: string): Promise<boolean> {
      const { status, body } = await disconnect("DELETE", `/integrations/${encodeURIComponent(integration)}`);
      if (status === 404) return false;
      if (status !== 200) throw new ErasureFailed("disconnect_failed", false, `${integration}: HTTP ${status}`);
      return isRecord(body) && body.disconnected === true;
    },
  };
}

export type PersonErasureClient = ReturnType<typeof createPersonErasureClient>;
