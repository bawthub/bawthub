import { type ModelAccessPath } from "@/app/tools/api";

export const PROVIDER_OPTIONS = [
  { value: "anthropic", label: "Anthropic" },
  { value: "openai", label: "OpenAI" },
  { value: "xai", label: "xAI" },
  { value: "zai", label: "Z.ai" },
  { value: "openrouter", label: "OpenRouter" },
  { value: "local", label: "Local" },
];
export const AUTH_OPTIONS = [
  { value: "oauth", label: "Subscription / OAuth" },
  { value: "api-key", label: "API key" },
  { value: "none", label: "No authentication" },
];
export const ENGINE_OPTIONS = [
  { value: "", label: "Provider hosted" },
  { value: "llama-cpp", label: "llama.cpp" },
  { value: "vllm", label: "vLLM" },
  { value: "ollama", label: "Ollama" },
];
export const TOOL_SUPPORT_OPTIONS = [
  { value: "", label: "Automatic (recommended)" },
  { value: "native", label: "Native tool calling" },
  { value: "react", label: "ReAct" },
  { value: "xml", label: "XML tools" },
  { value: "none", label: "No tools" },
];
export const PROTOCOL_OPTIONS = [
  { value: "chat-completions", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
] as Array<{ value: ModelAccessPath["protocol"]; label: string }>;

export const EMPTY_MODEL = {
  key: "",
  vendor: "",
  display_name: "",
  description: "",
  default_context_window: "",
  compact_threshold: "",
  pricing_threshold: "",
  default_tool_support: "",
};
export const EMPTY_ACCESS = {
  key: "",
  vendor: "",
  protocol: "chat-completions" as ModelAccessPath["protocol"],
  base_url: "",
  auth_mechanism: "api-key",
  engine_kind: "",
  system_prompt_overrides: {} as Record<string, string>,
  claude_proxy_system_prompt: "",
};
export const EMPTY_ENDPOINT = {
  endpoint_id: undefined as number | undefined,
  model_key: "",
  access_key: "",
  upstream_model_id: "",
  context_window_override: "",
  tool_support_override: "",
  serving_config: "{}",
  pricing: "",
  legacy_type: "",
};
export const EMPTY_COMBINED = {
  model_key: "",
  vendor: "",
  display_name: "",
  description: "",
  upstream_model_id: "",
  repo_id: "",
  filename: "",
  context_window: "",
  compact_threshold: "",
  pricing_threshold: "",
  default_tool_support: "",
  tool_support: "",
  price_in: "",
  price_out: "",
  price_cache_read: "",
  price_cache_write: "",
};

export const COMPACT_THRESHOLD_ERROR = "Compact threshold must be blank (global default) or a whole number from 100,000 to 1,000,000.";
export const PRICING_THRESHOLD_ERROR = "Long-context price threshold must be blank (200,000 default), 0 (no warning) or a whole number of tokens.";

/** Keeps a saved value the list doesn't offer selectable. */
export function withCurrentOption(options: Array<{ value: string; label: string }>, current: string) { return current && !options.some((option) => option.value === current) ? [...options, { value: current, label: current }] : options; }
/** The record id of a new provider setup, from what was chosen. */
export function accessKeyFor(value: typeof EMPTY_ACCESS): string { const vendor = value.vendor.trim().toLowerCase(); if (!vendor) return ""; if (vendor === "local") return `local-${value.engine_kind || "runtime"}`; if (vendor === "xai") return value.protocol === "responses" ? "xai-responses" : "xai-chat"; if (vendor === "zai" && value.protocol === "anthropic-messages") return "zai-anthropic"; return `${vendor}-${value.auth_mechanism || "access"}`; }
