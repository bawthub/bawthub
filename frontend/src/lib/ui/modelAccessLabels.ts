import type { ModelAccessPath } from "@/app/tools/api-types";

/** Credential labels distinguish ChatGPT app sign-in from Codex, for example. */
export function connectionLabel(access: Pick<ModelAccessPath, "connection" | "key">): string {
  return access.connection?.label || access.key;
}

export function accessUseLabel(access: Pick<ModelAccessPath, "protocol" | "auth_mechanism">): string {
  if (access.protocol === "responses") return access.auth_mechanism === "oauth" ? "Agents · ChatGPT subscription" : "Agents · API key";
  if (access.protocol === "anthropic-messages") return access.auth_mechanism === "oauth" ? "Claude agents · Subscription" : "Claude agents · API key";
  return "Chat bots";
}
