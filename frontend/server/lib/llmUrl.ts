/**
 * Resolve the llm-bawt backend URL.
 *
 * Ported from frontend/src/app/api/chat/_lib/llmUrl.ts. Same fallback
 * logic: explicit env var → probe fallback URLs → cache the winner.
 */

const EXPLICIT_LLM_URL =
  (process.env.BAWTHUB_LLM_URL || process.env.BACKEND_URL)?.replace(/\/+$/, "") || null;

const FALLBACK_LLM_URLS = [
  "http://127.0.0.1:8642",
  "http://host.docker.internal:8642",
] as const;

let cachedLlmUrl = EXPLICIT_LLM_URL;
let pendingResolution: Promise<string> | null = null;

async function isReachable(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    });
    return response.ok || response.status < 500;
  } catch {
    return false;
  }
}

export async function resolveLlmUrl(): Promise<string> {
  if (EXPLICIT_LLM_URL) return EXPLICIT_LLM_URL;
  if (cachedLlmUrl) return cachedLlmUrl;

  if (!pendingResolution) {
    pendingResolution = (async () => {
      for (const baseUrl of FALLBACK_LLM_URLS) {
        if (await isReachable(baseUrl)) {
          cachedLlmUrl = baseUrl;
          return baseUrl;
        }
      }

      cachedLlmUrl = FALLBACK_LLM_URLS[0];
      return cachedLlmUrl;
    })().finally(() => {
      pendingResolution = null;
    });
  }

  return pendingResolution;
}
