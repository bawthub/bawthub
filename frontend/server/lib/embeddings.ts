/**
 * Embedding client (TASK-417) — thin HTTP client to the local-model-bridge
 * `/embed` API. Mirrors the contract of llm-bawt's `memory/embeddings.py`
 * against the same service (MiniLM `all-MiniLM-L6-v2`, 384-dim).
 *
 * Wire contract:
 *   POST {EMBED_URL}/embed  {"texts": string[], "model"?: string}
 *     → 200 {"embeddings": number[][]}  (one vector per input text, in order)
 *   GET  {EMBED_URL}/health → {"ok": true, "model": string, "dim": number}
 *
 * Failure policy: returns `null` on persistent failure rather than throwing —
 * the reconciler treats a null as "leave this row stale, retry next pass", so a
 * bridge outage degrades embeddings to non-vector (keyword) search instead of
 * breaking task writes or reads.
 */

/** MiniLM dimension. Static — must match the `vector(384)` DB columns. */
export const EMBED_DIM = 384;

/** Default sentence-transformers model served by the bridge. */
export const EMBED_MODEL = "all-MiniLM-L6-v2";

/** Base URL of the bridge embed API (same env var as the llm-bawt app). */
const EMBED_URL = (
  process.env.LOCAL_MODEL_EMBED_URL || "http://local-model-bridge:8684"
).replace(/\/+$/, "");

/** Bounded retry for transient failures. */
const MAX_ATTEMPTS = 2;
const CONNECT_TIMEOUT_MS = 30_000;

interface EmbedResponse {
  embeddings?: unknown;
}

/**
 * Embed a batch of texts. Returns one vector per input (same order), or `null`
 * on persistent failure / malformed response. `texts` must be non-empty.
 */
export async function embedTexts(
  texts: string[],
  model: string = EMBED_MODEL,
): Promise<number[][] | null> {
  if (texts.length === 0) return [];

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let resp: Response;
    try {
      resp = await fetch(`${EMBED_URL}/embed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texts, model }),
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      });
    } catch (err) {
      lastErr = err; // connect/read timeout, conn refused — retry
      continue;
    }

    if (resp.ok) {
      const data = (await resp.json().catch(() => ({}))) as EmbedResponse;
      const embeddings = data.embeddings;
      if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
        // A well-formed 200 with the wrong shape won't fix itself on retry.
        lastErr = `malformed /embed response: ${
          Array.isArray(embeddings) ? `${embeddings.length} vectors` : typeof embeddings
        } for ${texts.length} texts`;
        break;
      }
      return embeddings as number[][];
    }

    // 4xx (except 408/429) is a client error that won't change on retry.
    if (resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429) {
      lastErr = `/embed HTTP ${resp.status}`;
      break;
    }
    lastErr = `/embed HTTP ${resp.status}`;
  }

  console.warn(
    `[embeddings] service unavailable at ${EMBED_URL} (${
      lastErr instanceof Error ? lastErr.message : String(lastErr)
    }); task embeddings will retry on the next reconcile pass`,
  );
  return null;
}

/** Liveness probe for the embed service (used by the admin reconcile route). */
export async function embedHealth(): Promise<{ ok: boolean; model?: string; dim?: number }> {
  try {
    const resp = await fetch(`${EMBED_URL}/health`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!resp.ok) return { ok: false };
    const data = (await resp.json()) as { ok?: boolean; model?: string; dim?: number };
    return { ok: data.ok === true, model: data.model, dim: data.dim };
  } catch {
    return { ok: false };
  }
}
