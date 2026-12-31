/** A readable name made from a model ID; a "vendor/" prefix is dropped. */
export function friendlyModelName(value: string): string {
  const name = value.replace(/\/+$/, "").split("/").pop() ?? value;
  return name.replace(/\.gguf$/i, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()).replace(/\bGpt\b/g, "GPT");
}

/** A listed model's name: the server's, or one made from the ID when an older server sends none (TASK-4234). */
export function listedModelName(model: { id: string; name?: string }): string {
  return model.name || friendlyModelName(model.id);
}

/** The name for the version of an Ollama model that serves another context size: its ID, or its readable name with the size. */
export function sizedModelName(model: { id: string; name?: string }, sizedId: string): string {
  const name = listedModelName(model);
  if (sizedId === model.id) return name;
  return name === model.id ? sizedId : `${name.replace(/ \d+[km]?$/i, "")} ${sizedId.split("-").pop()}`;
}

/** Search results with the models called exactly what was typed first, ahead of longer names that contain it (TASK-4639). */
export function exactNameFirst<T>(models: readonly T[], query: string, names: (model: T) => readonly string[]): T[] {
  const plain = (text: string) => text.trim().toLowerCase().replace(/[-_\s]+/g, " ");
  const wanted = plain(query);
  // A "vendor/" prefix isn't part of what people type.
  const exact = (model: T) => names(model).some((name) => plain(name) === wanted || plain(name.split("/").pop()!) === wanted);
  return [...models.filter(exact), ...models.filter((model) => !exact(model))];
}
