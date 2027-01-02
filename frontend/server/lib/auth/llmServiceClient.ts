/**
 * One transport for BawtHub's server-to-llm-bawt admin clients that carry the
 * TASK-1472 service bearer: the freeze API (adminGates.ts, TASK-1233) and the
 * grant tag API (botGrants.ts, TASK-1609). Each client names its own error
 * class and failure codes; the token handling, timeout and status mapping live
 * here once.
 *
 * The token is read here, in the auth layer, and never forwarded from a
 * request (identitySeam.test.ts). Every failure to reach a usable answer
 * throws the client's error with a stable code, which its route answers as a
 * 503. An upstream 401 is one of those: passing a 401 to the browser would
 * read as "select a user" and clear its selection.
 */

import { llmFetch } from "../llmFetch";
import { resolveLlmUrl } from "../llmUrl";
import { readServiceToken, ServiceTokenError } from "./serviceToken";

const TIMEOUT_MS = 5_000;

/** llm-bawt's answer: its status and JSON body (anything but 401/5xx; null only on a bare 404). */
export interface LlmServiceReply {
  status: number;
  body: unknown;
}

export interface LlmServiceDeps {
  fetch: typeof fetch;
  baseUrl: () => Promise<string>;
  token: () => string | null;
}

export const defaultLlmServiceDeps: LlmServiceDeps = {
  fetch: (...args) => fetch(...args),
  baseUrl: resolveLlmUrl,
  token: () => readServiceToken(),
};

/** The service-token failures every client shares. */
export type ServiceTokenFailure = "service_token_unconfigured" | "service_token_invalid" | "service_token_rejected";

export interface LlmServiceCodes<Code extends string> {
  /** llm-bawt didn't answer, or answered a 5xx without a recognised detail. */
  unreachable: Code;
  /** Optional distinct timeout code for long-running operations. */
  timeout?: Code;
  /** A 2xx-4xx answer (other than a bare 404) without a JSON body. */
  badResponse: Code;
  /** 5xx `detail` strings that are passed through as the failure code. */
  upstream503: ReadonlySet<Code | ServiceTokenFailure>;
}

export type LlmServiceMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface LlmServiceOptions {
  timeoutMs?: number;
  redirect?: RequestInit["redirect"];
  /** Domain errors the client maps itself. A rejected bearer is never passed through. */
  handledStatuses?: ReadonlySet<number>;
}

/** The bearer to send. Throws `fail` when there is none, or it can't be used. */
export function serviceBearer(deps: LlmServiceDeps, fail: (code: ServiceTokenFailure, message?: string) => Error): string {
  let value: string | null;
  try {
    value = deps.token();
  } catch (err) {
    if (err instanceof ServiceTokenError) throw fail("service_token_invalid", err.message);
    throw err;
  }
  if (!value) throw fail("service_token_unconfigured");
  return value;
}

/**
 * A `call(method, path, body?)` against `<llm-bawt>/v1<prefix><path>`. A thrown
 * failure is `fail(code, message)`; any other answer comes back for the route
 * to map, a bare 404 included (an older llm-bawt without the route).
 */
export function createLlmServiceCall<Code extends string>(
  deps: LlmServiceDeps,
  prefix: string,
  codes: LlmServiceCodes<Code>,
  fail: (code: Code | ServiceTokenFailure, message?: string) => Error,
  options: LlmServiceOptions = {},
) {
  return async function call(method: LlmServiceMethod, path: string, body?: unknown): Promise<LlmServiceReply> {
    const bearer = serviceBearer(deps, fail);
    let res: Response;
    try {
      res = await llmFetch(null, `${await deps.baseUrl()}/v1${prefix}${path}`, {
        fetchImpl: deps.fetch,
        method,
        headers: { Authorization: `Bearer ${bearer}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        ...(options.redirect ? { redirect: options.redirect } : {}),
        timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
      });
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") throw fail(codes.timeout ?? codes.unreachable);
      throw fail(codes.unreachable, err instanceof Error ? err.message : String(err));
    }
    const json: unknown = await res.json().catch((err: unknown) => {
      if (err instanceof Error && err.name === "TimeoutError") throw fail(codes.timeout ?? codes.unreachable);
      return null;
    });
    if (res.status === 401) throw fail("service_token_rejected");
    if (res.status >= 500 && !options.handledStatuses?.has(res.status)) {
      const detail = (json as { detail?: unknown } | null)?.detail;
      const passed = typeof detail === "string" && (codes.upstream503 as ReadonlySet<string>).has(detail);
      const code = passed ? (detail as Code | ServiceTokenFailure) : codes.unreachable;
      throw fail(code, `llm-bawt answered HTTP ${res.status}`);
    }
    // A bare 404 still means "no such route or record": the route decides what that is.
    if (json === null && res.status !== 404) {
      throw fail(codes.badResponse, `HTTP ${res.status} with no JSON body`);
    }
    return { status: res.status, body: json };
  };
}
