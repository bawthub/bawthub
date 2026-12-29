// Single source of truth for how an agent-bot model definition maps to the
// harness (bridge) that actually runs it — and, for OpenAI/ChatGPT models,
// how the same upstream model is expressed differently on the Codex bridge
// (native) vs the Claude bridge (via the in-process Anthropic-compat proxy,
// TASK-270).
//
// The BACKEND read-side authority is llm-bawt's `agent_backend_for_model_def`
// (src/llm_bawt/bot_types.py): type='codex' -> codex, type='claude-code' ->
// claude-code, type='agent_backend'+backend=X -> X. This module mirrors it
// for the UI's picker grouping and compatibility checks.

export type AgentHarness = "none" | "codex" | "claude-code";

/** Provider prefix that routes a claude-code turn through the ChatGPT proxy. */
export const CHATGPT_PROXY_PROVIDER = "openai_chatgpt";

/** Provider prefix for OpenAI's platform Responses API (API-key billing). */
export const OPENAI_PROXY_PROVIDER = "openai";

/** Provider prefix that routes a claude-code turn to xAI/Grok via the proxy. */
export const XAI_PROXY_PROVIDER = "xai";

/** Provider prefix that routes a claude-code turn to z.ai/GLM via the proxy. */
export const ZAI_PROXY_PROVIDER = "zai";

/** Model `type` values that denote an agent bridge rather than a chat provider. */
const HARNESS_BY_TYPE: Record<string, AgentHarness> = {
  codex: "codex",
  "claude-code": "claude-code",
};

/** Derive the harness a stored definition runs on, from its `type`. */
export function harnessForType(type: string | null | undefined): AgentHarness {
  return HARNESS_BY_TYPE[(type ?? "").toLowerCase()] ?? "none";
}

/** The `provider/` namespace of a model id (lowercased), or null if bare. */
export function modelIdNamespace(modelId: string | null | undefined): string | null {
  const m = (modelId ?? "").trim();
  const slash = m.indexOf("/");
  return slash > 0 ? m.slice(0, slash).toLowerCase() : null;
}

/**
 * The DISPLAY provider bucket a model belongs to, for grouping in the picker.
 * These are the canonical keys the UI groups + sorts on.
 */
export type ModelProvider =
  | "anthropic"
  | "openai"
  | "grok"
  | "zai"
  | "kimi"
  | "openrouter"
  | "google"
  | "codex"
  | "local"
  | "ollama-cloud"
  | "other";

/**
 * Access path → the `provider/` namespace prefix the claude-code bridge proxy
 * routes on, or null when the path isn't proxied. Exact mirror of llm-bawt's
 * `ModelCatalog._provider_prefix` (src/llm_bawt/model_catalog.py) — keep the
 * two in sync. OpenAI paths are keyed by access-path KEY, not vendor.
 */
export function proxyProviderPrefix(path: {
  access_path_key?: string | null;
  access_vendor?: string | null;
  protocol?: string | null;
}): string | null {
  switch (path.access_path_key) {
    case "openai-oauth": return CHATGPT_PROXY_PROVIDER;
    case "openai-chatgpt-app": return "chatgpt_app";
    case "openai-responses": return OPENAI_PROXY_PROVIDER;
  }
  switch (path.access_vendor) {
    case "xai": return XAI_PROXY_PROVIDER;
    case "zai": return ZAI_PROXY_PROVIDER;
    case "moonshot": return "moonshot";
    case "kimi": return "kimi_coding";
    case "openrouter": return "openrouter";
    case "local": return path.protocol === "anthropic-messages" ? "local" : null;
  }
  return null;
}

/**
 * claude-code model_id namespace prefix → display provider bucket. A
 * `type=claude-code` model runs either natively on the Anthropic subscription
 * (bare id, e.g. `opus[1m]`) or through the Anthropic-compat proxy to a
 * non-Anthropic upstream, namespaced `<provider>/<upstream>`. The namespace is the ONLY signal in /v1/models that tells
 * a native Claude model apart from a proxied OpenAI/xAI/z.ai one — the richer
 * `extra.provider` isn't exposed by that endpoint.
 */
const PROXY_PREFIX_TO_PROVIDER: Record<string, ModelProvider> = {
  [CHATGPT_PROXY_PROVIDER]: "openai",
  chatgpt_app: "openai",
  local: "local",
  [OPENAI_PROXY_PROVIDER]: "openai",
  [XAI_PROXY_PROVIDER]: "grok",
  [ZAI_PROXY_PROVIDER]: "zai",
  kimi_coding: "kimi",
  moonshot: "kimi",
  openrouter: "openrouter",
};

/**
 * Derive the display provider bucket for a model definition. This is
 * PRESENTATION ONLY — never decide compatibility with it (use
 * isModelCompatibleWithBackend). For claude-code models the bucket comes from
 * the model_id namespace so the picker can subgroup the proxied
 * OpenAI/xAI/z.ai upstreams away from the native Anthropic subscription
 * (both share `type=claude-code`). Other types map straight from `type`.
 */
export function providerForModel(
  model: { type?: string | null; model_id?: string | null; provider_hint?: string | null },
): ModelProvider {
  const hint = (model.provider_hint ?? "").toLowerCase();
  if (hint === "xai") return "grok";
  if (hint === "zai") return "zai";
  if (hint === "kimi" || hint === "moonshot") return "kimi";
  if (hint === "openrouter") return "openrouter";
  if (["anthropic", "openai", "google", "local", "ollama-cloud", "codex", "grok"].includes(hint)) {
    return hint as ModelProvider;
  }
  const type = (model.type ?? "").toLowerCase();
  if (type === "claude-code") {
    const ns = modelIdNamespace(model.model_id);
    if (!ns) return "anthropic"; // bare id → native Anthropic subscription
    return PROXY_PREFIX_TO_PROVIDER[ns] ?? "other";
  }
  if (type === "codex") return "codex";
  if (type === "openai") return "openai";
  if (type === "grok") return "grok";
  if (type === "anthropic") return "anthropic";
  if (type === "google") return "google";
  if (type === "gguf" || type === "vllm" || type === "ollama" || type === "huggingface") {
    return "local";
  }
  return "other";
}

/**
 * Does a model definition's `type` satisfy an agent bot's `agent_backend`?
 * Mirrors the backend authority `agent_backend_for_model_def`
 * (llm-bawt/bot_types.py) + `_validate_agent_default_model`: only the
 * catalog-model backends (codex, claude-code) gate on type; plain chat bots
 * are permissive here (the chat path owns the model).
 *
 * Use THIS — never a string heuristic on the model id — to decide whether a
 * model may be assigned to an agent bot, so the picker and the server never
 * disagree (the disagreement is what let a `type=claude-code` model like
 * `openai_chatgpt/gpt-5.5` get assigned to a codex bot and fail at runtime).
 */
export function isModelCompatibleWithBackend(
  modelType: string | null | undefined,
  agentBackend: string | null | undefined,
  harnesses?: readonly string[] | null,
): boolean {
  const backend = (agentBackend ?? "").toLowerCase();
  const type = (modelType ?? "").toLowerCase();
  // Agent bridges gate on the model's resolved type (llm-bawt core.py
  // _initialize_client keys the client off `type`):
  if (backend === "codex") return harnessForType(type) === "codex";
  if (backend === "claude-code") return harnessForType(type) === "claude-code";
  // Chat bot: when the server lists the runtimes this route serves
  // (ProtocolCompatibility.bot_harnesses, the bot save's own rule), use it.
  // That is how an API-key Anthropic route — typed claude-code for the
  // bridge — still reaches a plain chat bot, while OAuth routes don't.
  if (harnesses) return harnesses.includes("chat");
  // Chat bot (no agent_backend): every non-bridge type is a chat/local client
  // (type=openai → OpenAIClient incl. any OpenAI-compatible API-key provider
  // via base_url — Anthropic, Google, z.ai …; type=grok → GrokClient;
  // gguf/vllm/ollama → local). Only the agent-bridge types are excluded.
  return !AGENT_BRIDGE_MODEL_TYPES.has(type);
}

/**
 * Model `type` values that require an agent bridge (OAuth/subscription
 * runtime) and therefore CANNOT back a plain chat bot. Everything else
 * (api-key `openai`/`grok`, local `gguf`/`vllm`/`ollama`/`huggingface`) is a
 * chat client. Mirrors the client factory in llm-bawt core.py.
 */
export const AGENT_BRIDGE_MODEL_TYPES: ReadonlySet<string> = new Set([
  "claude-code",
  "codex",
  "agent_backend",
]);

/** Agent backends whose `default_model` is strictly gated on model `type`. */
export function backendGatesOnModelType(
  agentBackend: string | null | undefined,
): boolean {
  const backend = (agentBackend ?? "").toLowerCase();
  return backend === "codex" || backend === "claude-code";
}
