// Shared, stateless text refinement. Every instruction is resolved from the
// editable prompt registry when used; the model comes from maintenance_model.

const PROMPT_KEYS = {
  guard: "refine.system_guard",
  instruction: "refine.default_instruction",
  frame: "refine.user_frame",
} as const;

export interface RefineOptions {
  /** The text to rewrite. */
  text: string;
  /** Optional caller/user instruction; undefined resolves the registry default. */
  instruction?: string;
  /** Explicit model choice; otherwise the global maintenance_model is used. */
  model?: string;
  /** The bot whose text this is, so an automatic model stays one that may see it. */
  botId?: string;
  /** Sampling temperature. Low by default to preserve substance. */
  temperature?: number;
  /** Cancel prompt lookup and completion together. */
  signal?: AbortSignal;
}

interface CompletionResponse {
  content?: string;
  detail?: unknown;
  error?: unknown;
  message?: unknown;
}

/** Fetch a live global prompt. Missing, empty and unreachable prompts never fall back to source text. */
export async function loadRefinePrompt(key: string, signal?: AbortSignal): Promise<string> {
  let response: Response;
  try {
    response = await fetch(
      `/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}?scope_type=global&exact=true${key === PROMPT_KEYS.frame ? "&raw_template=true" : ""}`,
      { cache: "no-store", signal },
    );
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
    throw new Error(`Refine prompt ${key} could not be loaded; check the prompt registry connection.`, { cause: error });
  }
  if (!response.ok) throw new Error(`Refine prompt ${key} is unavailable (${response.status}).`);
  const payload = (await response.json().catch(() => null)) as { body?: unknown } | null;
  if (typeof payload?.body !== "string" || !payload.body.trim()) {
    throw new Error(`Refine prompt ${key} is unavailable or empty.`);
  }
  return payload.body;
}

/** Render only the two declared variables, once. User text is never scanned as a template. */
function renderFrame(template: string, instruction: string, text: string): string {
  const vars: Record<string, string> = { instruction, text_json: JSON.stringify(text) };
  const seen = new Set<string>();
  const rendered = template.replace(/\{\{([^{}]*)\}\}|\{([a-zA-Z_]\w*)\}/g, (match, escaped: string | undefined, name: string | undefined) => {
    if (escaped !== undefined) return `{${escaped}}`;
    // Literal braces in a template are data; only declared variables render.
    if (!name || !(name in vars)) return match;
    seen.add(name);
    return vars[name];
  });
  if (!seen.has("instruction") || !seen.has("text_json")) {
    throw new Error("Refine prompt refine.user_frame is missing required placeholders.");
  }
  return rendered;
}

/** Strip a single wrapping ```-fence the model may have added. */
function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  const withoutOpen = trimmed.replace(/^```[^\n]*\n?/, "");
  return withoutOpen.replace(/\n?```$/, "").trim();
}

/** Refine without history, tools or a provider-specific fallback. */
export async function refineText({
  text,
  instruction,
  model,
  botId,
  temperature = 0.2,
  signal,
}: RefineOptions): Promise<string> {
  const source = text ?? "";
  if (!source.trim()) throw new Error("Nothing to refine — the text is empty.");
  if (instruction !== undefined && !instruction.trim()) {
    throw new Error("The refine instruction is empty.");
  }
  if (model !== undefined && !model.trim()) throw new Error("The selected model is empty.");

  const [guard, frame, defaultInstruction] = await Promise.all([
    loadRefinePrompt(PROMPT_KEYS.guard, signal),
    loadRefinePrompt(PROMPT_KEYS.frame, signal),
    instruction === undefined ? loadRefinePrompt(PROMPT_KEYS.instruction, signal) : Promise.resolve(instruction),
  ]);
  const prompt = renderFrame(frame, defaultInstruction, source);
  const response = await fetch("/api/chat/proxy/v1/llm/complete", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      prompt,
      system: guard,
      caller: "refine",
      temperature,
      // Scale the output allowance with the source instead of truncating long drafts.
      max_tokens: Math.max(512, Math.min(8192, Math.ceil(source.length / 2))),
      ...(model === undefined ? {} : { model }),
      ...(botId ? { usage_bot_id: botId } : {}),
    }),
  });
  const payload = (await response.json().catch(() => ({}))) as CompletionResponse;
  if (!response.ok) {
    const raw = payload.detail ?? payload.error ?? payload.message;
    const message = typeof raw === "string" ? raw : raw ? JSON.stringify(raw) : `Refine failed (${response.status})`;
    if (response.status === 429) {
      throw new Error(`LLM rate or quota limit reached for the configured model: ${message}`);
    }
    throw new Error(message);
  }
  const refined = stripCodeFence(typeof payload.content === "string" ? payload.content : "");
  if (!refined) throw new Error("The model returned an empty result.");
  return refined;
}
