// Ollama's public model library, searched through llm-bawt (TASK-3715).

import { ollamaLibraryName, sameOllamaModel } from "./ollamaPull";

export interface LibraryModel {
  name: string;
  description: string;
  badges: string[];
}

/** One download. Tags that point at the same files are one version. */
export interface LibraryVersion {
  tags: string[];
  /** Null for a version that only runs on Ollama's cloud. */
  size: string | null;
  context_length: number | null;
  input: string | null;
}

export interface LibraryVersions {
  name: string;
  tag: string | null;
  versions: LibraryVersion[];
}

export type LibraryTarget = { kind: "search" | "versions"; value: string };

/** A pasted link, `name:tag` or `owner/name` names one model; anything else is a search. */
export function libraryTarget(query: string): LibraryTarget | null {
  const text = query.trim().replace(/:+$/, "");
  if (!text) return null;
  const name = ollamaLibraryName(text);
  return name && (name !== text || /[:/]/.test(name)) ? { kind: "versions", value: name } : { kind: "search", value: text };
}

/** The versions to show for a typed tag: exactly it, else the ones containing it, else all. */
export function matchVersions({ tag, versions }: LibraryVersions): { exact: boolean; versions: LibraryVersion[] } {
  if (!tag) return { exact: false, versions };
  const exact = versions.filter((version) => version.tags.includes(tag));
  if (exact.length) return { exact: true, versions: exact };
  const partial = versions.filter((version) => version.tags.some((item) => item.toLowerCase().includes(tag.toLowerCase())));
  return { exact: false, versions: partial.length ? partial : versions };
}

/** The tag to download and show: the typed one, else a specific tag over "latest". */
export function versionTag(version: LibraryVersion, asked: string | null): string {
  if (asked && version.tags.includes(asked)) return asked;
  return version.tags.find((tag) => tag !== "latest") ?? version.tags[0];
}

export function versionOnServer(name: string, version: LibraryVersion, pulled: readonly string[]): boolean {
  return version.tags.some((tag) => pulled.some((id) => sameOllamaModel(id, `${name}:${tag}`)));
}

export function contextLabel(tokens: number): string {
  if (tokens >= 1024 * 1024) return `${+(tokens / (1024 * 1024)).toFixed(1)}M context`;
  return tokens >= 1024 ? `${Math.round(tokens / 1024)}K context` : `${tokens} context`;
}

/** The library answered that this model doesn't exist (as opposed to not answering). */
export class LibraryNotFoundError extends Error {}

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/chat/proxy/v1/models/ollama/library${path}`, { signal, cache: "no-store" });
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null);
  const message = typeof body?.detail === "string" ? body.detail : "Couldn't search Ollama's library.";
  throw response.status === 404 ? new LibraryNotFoundError(message) : new Error(message);
}

export async function searchLibrary(query: string, signal: AbortSignal): Promise<LibraryModel[]> {
  return (await get<{ models: LibraryModel[] }>(`?q=${encodeURIComponent(query)}`, signal)).models;
}

export function libraryVersions(name: string, signal: AbortSignal): Promise<LibraryVersions> {
  return get<LibraryVersions>(`/versions?name=${encodeURIComponent(name)}`, signal);
}

/** Whether the library marks a model as embeddings only. Only search results carry
 *  that, so a model it can't find counts as unknown, not as embedding-only. */
export async function isEmbeddingOnly(name: string, signal: AbortSignal): Promise<boolean> {
  const base = name.split(":")[0];
  const models = await searchLibrary(base, signal).catch(() => []);
  const badges = models.find((model) => model.name === base)?.badges ?? [];
  return badges.includes("embedding") && !badges.includes("tools") && !badges.includes("thinking");
}
