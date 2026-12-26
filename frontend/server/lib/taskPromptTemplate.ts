/**
 * Shared prompt-template fetch/render helpers (TASK-702).
 *
 * Extracted from `server/routes/tasks.ts` so the dispatch service and the
 * docs route both use one implementation. `agents.task_execution` (dispatch)
 * and `agents.docs` (docs) live in the llm-bawt prompt registry — this
 * module handles the cache + `{{var}}` → `{var}` normalization required by
 * `renderTaskPromptTemplate`.
 */
import { llmFetch } from "./llmFetch";

const PROMPT_CACHE_TTL_MS = 5 * 60 * 1000;

interface CachedTemplate {
  body: string;
  fetchedAt: number;
}

const promptCache = new Map<string, CachedTemplate>();

export interface FetchPromptTemplateOptions {
  now?: () => number;
  fetchImpl?: typeof fetch;
}

/**
 * Fetch a global prompt template by key from llm-bawt, caching successful
 * lookups for {@link PROMPT_CACHE_TTL_MS}. Returns `null` when the template
 * is missing or the request fails. llm-bawt already serves its packaged
 * default when no row exists, so dispatch callers fail on null rather than
 * keep a second copy of the prompt (TASK-1548).
 *
 * The `{{var}}` → `{var}` normalization exists because the prompt registry
 * stores Jinja-style tokens but callers pass a flat `{key: value}` map to
 * {@link renderTaskPromptTemplate}.
 */
export async function fetchPromptTemplate(
  key: string,
  llmUrl: string,
  options: FetchPromptTemplateOptions = {},
): Promise<string | null> {
  const now = options.now ?? Date.now;
  const cached = promptCache.get(key);
  if (cached && now() - cached.fetchedAt < PROMPT_CACHE_TTL_MS) {
    return cached.body;
  }
  try {
    const resp = await llmFetch(null,
      `${llmUrl.replace(/\/+$/, "")}/v1/prompts/${encodeURIComponent(key)}?scope_type=global`,
      { fetchImpl: options.fetchImpl },
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as { body?: unknown };
    if (typeof data.body === "string") {
      const body = data.body.replace(/\{\{([^{}]*)\}\}/g, "{$1}");
      promptCache.set(key, { body, fetchedAt: now() });
      return body;
    }
  } catch {
    // Fall through to null; the caller decides how to fail.
  }
  return null;
}

/**
 * Render `{var}` placeholders using a flat variable map. Unknown keys are
 * left untouched so a template author can spot missing variables in the
 * rendered output rather than seeing them silently disappear.
 */
export function renderTaskPromptTemplate(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in vars ? vars[key] : match,
  );
}
