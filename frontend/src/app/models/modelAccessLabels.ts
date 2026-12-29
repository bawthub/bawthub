import type { ModelAccessPath } from "@/lib/api-types";

import { isOllamaAccess, LLAMA_SERVER_ACCESS } from "./modelProviders";

/** Credential labels distinguish ChatGPT app sign-in from Codex, for example. */
export function connectionLabel(access: Pick<ModelAccessPath, "connection" | "key"> & { engine_kind?: string | null }): string {
  return access.connection?.label || (isOllamaAccess(access) ? "Ollama" : access.key);
}

/** Which bots a connection is for. "Best for" where the others can use it too (TASK-4645). */
export function accessUseLabel(access: Pick<ModelAccessPath, "protocol" | "auth_mechanism"> & { key?: string; engine_kind?: string | null }): string {
  if (isOllamaAccess(access) || access.key === LLAMA_SERVER_ACCESS) return "Chat bots and agents";
  if (access.protocol === "responses") return "Agents";
  if (access.protocol === "anthropic-messages") return access.auth_mechanism === "oauth" ? "Claude agents" : "Best for Claude agents";
  return "Best for chat bots";
}
