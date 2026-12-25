/**
 * The one way a route calls llm-bawt: a time limit, the browser's cancel for
 * reads, and the request id, so one failure can be followed through both
 * services' logs. Pair it with `llmUnavailable` for the reply when it fails.
 */
import type { Context } from "hono";
import { BACKEND_UNAVAILABLE } from "@/lib/backendUnavailable";
import { resolveLlmUrl } from "./llmUrl";

export const LLM_TIMEOUT_MS = 30_000;

export type LlmFetchInit = Omit<RequestInit, "headers"> & {
  headers?: Record<string, string>;
  /** Limit for the whole reply, body included. Null for streams and other open-ended work. */
  timeoutMs?: number | null;
};

function requestIdOf(c: Context | null): string | undefined {
  return c?.get("requestId" as never) as string | undefined;
}

/**
 * `c` is null for work no request started (boot). `path` is a llm-bawt path
 * ("/v1/…") or an already resolved URL. Reads stop when the browser leaves;
 * a write runs on, because llm-bawt may already have acted on it, unless the
 * caller passes its own `signal`.
 */
export async function llmFetch(c: Context | null, path: string, init: LlmFetchInit = {}): Promise<Response> {
  const { timeoutMs = LLM_TIMEOUT_MS, headers, signal, ...rest } = init;
  const read = !init.method || init.method === "GET" || init.method === "HEAD";
  const signals = [
    signal ?? (read ? c?.req.raw.signal : undefined),
    timeoutMs === null ? undefined : AbortSignal.timeout(timeoutMs),
  ].filter((s): s is AbortSignal => !!s);
  const id = requestIdOf(c);
  return fetch(path.startsWith("/") ? `${await resolveLlmUrl()}${path}` : path, {
    cache: "no-store",
    ...rest,
    headers: { ...headers, ...(id ? { "X-Request-ID": id } : {}) },
    ...(signals.length ? { signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals) } : {}),
  });
}

/** Logs why a call to llm-bawt failed. A browser that left is not a failure. */
export function logLlmFailure(c: Context, err: unknown): void {
  if (c.req.raw.signal.aborted) return;
  const cause = (err as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
  const why = [err instanceof Error ? `${err.name}: ${err.message}` : String(err), cause?.code ?? cause?.message]
    .filter(Boolean).join(" / ");
  console.warn(`[llm-bawt] ${c.req.method} ${c.req.path} failed: ${why} req=${requestIdOf(c) ?? "-"}`);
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
