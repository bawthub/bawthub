/** A readable name made from a model ID; a "vendor/" prefix is dropped. */
export function friendlyModelName(value: string): string {
  const name = value.replace(/\/+$/, "").split("/").pop() ?? value;
  return name.replace(/\.gguf$/i, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()).replace(/\bGpt\b/g, "GPT");
}

/** A listed model's name: the server's, or one made from the ID when an older server sends none (TASK-4234). */
export function listedModelName(model: { id: string; name?: string }): string {
  return model.name || friendlyModelName(model.id);
}
