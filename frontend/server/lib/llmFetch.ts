/**
 * The one way a route calls llm-bawt: a time limit, the browser's cancel for
 * reads, and the request id, so one failure can be followed through both
 * services' logs. Pair it with `llmUnavailable` for the reply when it fails.
 */
import type { Context } from "hono";
import { BACKEND_UNAVAILABLE } from "@/lib/backendUnavailable";
import { requestUser, requestUserIsAdmin, requestUserVia } from "./identity/requestUser";
import { resolveLlmUrl } from "./llmUrl";
import { requestIdStore } from "./requestIdStore";

export const LLM_TIMEOUT_MS = 30_000;

export type LlmFetchInit = Omit<RequestInit, "headers"> & {
  headers?: Record<string, string>;
  /** Limit for the whole reply, body included. Null for streams and other open-ended work. */
  timeoutMs?: number | null;
  /** Limit until the reply starts, instead of `timeoutMs`: for a body that is passed on as it arrives. */
  startTimeoutMs?: number;
  /** For tests. */
  fetchImpl?: typeof fetch;
};

/**
 * Whose window this is, for llm-bawt's web_user() and limited_to(): it keeps
 * a person who isn't an admin to their own records and to the bots they may
 * see. Only a signed-in person counts: a picked profile proves nothing, and a
 * bot is not the person it acts for.
 */
function person(c: Context | null): Record<string, string> {
  const user = c && requestUser(c);
  const via = c && requestUserVia(c);
  if (!user || (via !== "session" && via !== "proxy")) return {};
  return { "X-BawtHub-User": user, ...(requestUserIsAdmin(c) ? { "X-BawtHub-Admin": "1" } : {}) };
}

const isRead = (method: string) => method === "GET" || method === "HEAD";

/**
 * `c` is null for boot work, shared caches and other calls no single browser
 * should cancel, and for reads whose answer isn't one person's; the request id
 * still goes along when there is one. With `c`, llm-bawt is told who is asking.
 * `path` is a llm-bawt path ("/v1/…") or an already resolved URL. Reads stop when the browser leaves;
 * a write runs on, because llm-bawt may already have acted on it, and so does
 * a read made for one. The caller's own `signal` replaces that rule; null
 * means the browser never stops it.
 */
export async function llmFetch(c: Context | null, path: string, init: LlmFetchInit = {}): Promise<Response> {
  const { startTimeoutMs, timeoutMs = startTimeoutMs ? null : LLM_TIMEOUT_MS, headers, signal, fetchImpl = fetch, ...rest } = init;
  const read = isRead(init.method ?? "GET") && isRead(c?.req.method ?? "GET");
  const start = startTimeoutMs ? new AbortController() : undefined;
  const signals = [
    signal === undefined && read ? c?.req.raw.signal : signal,
    start?.signal,
    timeoutMs === null ? undefined : AbortSignal.timeout(timeoutMs),
  ].filter((s): s is AbortSignal => !!s);
  const id = requestIdStore.getStore();
  const url = path.startsWith("/") ? `${await resolveLlmUrl()}${path}` : path;
  const timer = start && setTimeout(() => start.abort(new DOMException("No reply in time", "TimeoutError")), startTimeoutMs);
  try {
    return await fetchImpl(url, {
      cache: "no-store",
      ...rest,
      headers: { ...headers, ...person(c), ...(id ? { "X-Request-ID": id } : {}) },
      ...(signals.length ? { signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals) } : {}),
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Logs why a call to llm-bawt failed. A browser that left is not a failure. */
export function logLlmFailure(c: Context, err: unknown): void {
  if (c.req.raw.signal.aborted) return;
  const cause = (err as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
  const why = [err instanceof Error ? `${err.name}: ${err.message}` : String(err), cause?.code ?? cause?.message]
    .filter(Boolean).join(" / ");
  console.warn(`[llm-bawt] ${c.req.method} ${c.req.path} failed: ${why} req=${requestIdStore.getStore() ?? "-"}`);
}

/**
 * The reply for any failed call to llm-bawt: 503 with one code, never the
 * network error itself, which names internal hosts. `body` adds the fields
 * that route's caller reads.
 */
export function llmUnavailable(c: Context, err: unknown, body: Record<string, unknown> = {}): Response {
  logLlmFailure(c, err);
  return c.json({ error: "Backend unavailable", ...body, code: BACKEND_UNAVAILABLE }, 503);
}
