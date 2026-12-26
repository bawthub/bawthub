/** A readable name made from a model ID; a "vendor/" prefix is dropped. */
export function friendlyModelName(value: string): string {
  const name = value.replace(/\/+$/, "").split("/").pop() ?? value;
  return name.replace(/\.gguf$/i, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/**
 * The name to suggest for a listed model. OpenRouter lists its own name as
 * "Vendor: Model", which has the right capitals; the vendor part is dropped (TASK-3851).
 */
export function suggestedModelName(vendor: string | undefined, id: string, listed: string | undefined): string {
  const name = vendor === "openrouter" ? listed?.replace(/^[^:]+:\s+/, "").trim() : "";
  return name || friendlyModelName(id);
}
