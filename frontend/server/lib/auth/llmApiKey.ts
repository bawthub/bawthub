/**
 * BawtHub's per-caller llm-bawt API key (llm-bawt TASK-2380).
 *
 * llm-bawt exports one key per caller into that caller's own directory; the
 * deployment points `LLM_BAWT_API_KEY_FILE` at it. `installLlmApiKeyFetch()`
 * wraps the process's global `fetch` once at startup so every request whose
 * origin is llm-bawt carries `X-LLM-Bawt-Key`, the Google Home integration
 * proxy and direct route fetches included, without touching each call site.
 *
 * The file is re-read on every call (a replaced key needs no restart). With no
 * file configured or readable no header is added: llm-bawt decides, which in
 * its `log` mode admits and records the call. A header the caller already set
 * is never replaced, and other origins never see the key.
 */

import { readFileSync } from "node:fs";

export const LLM_API_KEY_HEADER = "X-LLM-Bawt-Key";
const FILE_ENV = "LLM_BAWT_API_KEY_FILE";

/** The key from `LLM_BAWT_API_KEY_FILE`, or null when unset, unreadable or empty. */
export function readLlmApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const file = env[FILE_ENV]?.trim();
  if (!file) return null;
  try {
    return readFileSync(file, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** Origins that are llm-bawt: the explicit backend URL plus llmUrl.ts's fallbacks. */
export function llmOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const urls = [
    env.BAWTHUB_LLM_URL,
    env.BACKEND_URL,
    "http://127.0.0.1:8642",
    "http://host.docker.internal:8642",
  ];
  const origins = new Set<string>();
  for (const url of urls) {
    if (!url) continue;
    try {
      origins.add(new URL(url).origin);
    } catch {
      // A malformed URL can't match a request; llmUrl.ts reports it.
    }
  }
  return origins;
}

function requestUrl(input: Parameters<typeof fetch>[0]): string | null {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return (input as Request).url ?? null;
}

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function originOf(url: string | null): string | null {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
}

/**
 * A fetch that adds the key to llm-bawt requests and passes everything else
 * through untouched. A keyed request never lets fetch follow a redirect on its
 * own (fetch would copy the key to any destination): redirects are taken one
 * hop at a time, re-keyed only while the destination is still llm-bawt, and a
 * hop that leaves llm-bawt is refused like `redirect: "error"`.
 */
export function withLlmApiKey(
  inner: typeof fetch,
  origins: Set<string>,
  key: () => string | null = readLlmApiKey,
): typeof fetch {
  const keyed = async (url: string, init: RequestInit, value: string, hops: number): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set(LLM_API_KEY_HEADER, value);
    const wanted = init.redirect ?? "follow";
    const response = await inner(url, { ...init, headers, redirect: "manual" });
    const location = response.headers.get("location");
    if (wanted === "manual" || !REDIRECT_STATUSES.has(response.status) || !location) return response;
    if (wanted === "error") throw new TypeError("fetch failed: redirect refused");
    const next = new URL(location, url).href;
    if (!origins.has(originOf(next) ?? "")) {
      throw new TypeError("fetch failed: redirect away from llm-bawt refused (the request carries its API key)");
    }
    if (hops >= MAX_REDIRECTS) throw new TypeError("fetch failed: too many redirects");
    const toGet = response.status === 303 || ((response.status === 301 || response.status === 302) && init.method && init.method !== "GET" && init.method !== "HEAD");
    if (!toGet && init.body != null && typeof init.body !== "string") {
      throw new TypeError("fetch failed: cannot replay a streamed body across a redirect");
    }
    const nextInit: RequestInit = toGet ? { ...init, method: "GET", body: undefined } : init;
    return keyed(next, nextInit, value, hops + 1);
  };

  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const raw = requestUrl(input);
    const origin = originOf(raw);
    if (!raw || !origin || !origins.has(origin)) return inner(input, init);
    const base = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    // A key the caller set itself is kept, and gets the same hop protection.
    const value = base.get(LLM_API_KEY_HEADER) ?? key();
    if (!value) return inner(input, init);
    if (input instanceof Request) {
      // Fold the Request into init so each hop can be rebuilt; init overrides.
      const { method, signal, redirect } = input;
      return keyed(raw, { method, signal, redirect, body: input.body, duplex: "half", ...init, headers: base } as RequestInit, value, 0);
    }
    return keyed(raw, { ...init, headers: base }, value, 0);
  }) as typeof fetch;
}

let installed = false;

/** Wrap `globalThis.fetch` once; later calls are no-ops. */
export function installLlmApiKeyFetch(env: NodeJS.ProcessEnv = process.env): void {
  if (installed) return;
  installed = true;
  globalThis.fetch = withLlmApiKey(globalThis.fetch.bind(globalThis), llmOrigins(env), () => readLlmApiKey(env));
}
