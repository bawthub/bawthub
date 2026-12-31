// Models Ollama can download, searched through llm-bawt: Ollama's own library
// (TASK-3715) and Hugging Face (TASK-5064).

import { requestJson } from "@/lib/apiClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { sizeLabel } from "./ollamaContext";
import { ollamaLibraryName, sameOllamaModel } from "./ollamaPull";

export type LibrarySource = "ollama" | "huggingface";
export const SOURCE_NAME: Record<LibrarySource, string> = { ollama: "Ollama's library", huggingface: "Hugging Face" };

export interface LibraryModel {
  name: string;
  description: string;
  badges: string[];
}

/** One download. Tags that point at the same files are one version. */
export interface LibraryVersion {
  tags: string[];
  /** What to call it, where the tag is a whole file name (Hugging Face). */
  label?: string;
  /** Null for a version that only runs on Ollama's cloud. */
  size: string | null;
  context_length: number | null;
  input: string | null;
  /** Whether it fits the server's graphics card; missing when the card isn't known. */
  fits?: boolean;
  suggested?: boolean;
}

export interface LibraryVersions {
  name: string;
  tag: string | null;
  versions: LibraryVersion[];
  /** Something to do first, and the page to do it on. */
  notice?: { text: string; url: string };
}

export type LibraryTarget = { kind: "search" | "versions"; value: string };

const HF_LINK = /^(?:ollama\s+(?:run|pull)\s+)?(?:https?:\/\/)?(?:www\.)?(?:huggingface\.co|hf\.co)\/([^?#\s]+)/i;

/** What a search means to each source, or null when it can't be there. A pasted link, `name:tag`
 *  or (at Ollama) `owner/name` names one model; a link to a Hugging Face owner lists their models. */
export function libraryTarget(query: string, source: LibrarySource): LibraryTarget | null {
  const text = query.trim().replace(/:+$/, "");
  if (!text) return null;
  const link = HF_LINK.exec(text);
  if (link) return source === "ollama" ? null : { kind: link[1].split("/").filter(Boolean).length > 1 ? "versions" : "search", value: text };
  const name = ollamaLibraryName(text);
  const named = name !== null && (name !== text || /[:/]/.test(name));
  if (source === "ollama") return named ? { kind: "versions", value: name } : { kind: "search", value: text };
  return named && (name !== text || name.includes(":")) ? null : { kind: "search", value: text };
}

/** The versions to show for a typed tag: exactly it, else the ones containing it, else all. */
export function matchVersions({ tag, versions }: LibraryVersions): { exact: boolean; versions: LibraryVersion[] } {
  if (!tag) return { exact: false, versions };
  const names = (version: LibraryVersion) => [...version.tags, version.label ?? ""].map((name) => name.toLowerCase());
  const asked = tag.toLowerCase();
  const exact = versions.filter((version) => names(version).includes(asked));
  if (exact.length) return { exact: true, versions: exact };
  const partial = versions.filter((version) => names(version).some((name) => name.includes(asked)));
  return { exact: false, versions: partial.length ? partial : versions };
}

/** The tag to download and show: the typed one, else a specific tag over "latest". */
export function versionTag(version: LibraryVersion, asked: string | null): string {
  if (asked && version.tags.includes(asked)) return asked;
  return version.tags.find((tag) => tag !== "latest") ?? version.tags[0];
}

export function versionOnServer(name: string, version: LibraryVersion, pulled: readonly string[]): boolean {
  const tags = version.label ? [...version.tags, version.label] : version.tags;
  return tags.some((tag) => pulled.some((id) => sameOllamaModel(id, `${name}:${tag}`)));
}

export function contextLabel(tokens: number): string {
  return `${sizeLabel(tokens)} context`;
}

/** A 404 or 400 means the library answered that this model can't be had, as opposed to not answering. */
const get = <T>(path: string, init: RequestInit): Promise<T> =>
  requestJson<T>(`/api/chat/proxy/v1/models/ollama/library${path}`, init, "Couldn't search for models");

export async function searchLibrary(query: string, source: LibrarySource, signal: AbortSignal): Promise<LibraryModel[]> {
  return (await get<{ models: LibraryModel[] }>(`?q=${encodeURIComponent(query)}&source=${source}`, failureShownByCaller({ signal }))).models;
}

/** `access` is the Ollama server it would go to, whose graphics card decides what fits. */
export function libraryVersions(name: string, access: string, signal: AbortSignal): Promise<LibraryVersions> {
  return get<LibraryVersions>(`/versions?name=${encodeURIComponent(name)}&access=${encodeURIComponent(access)}`, failureShownByCaller({ signal }));
}

/** Whether the library marks a model as embeddings only. Only search results carry
 *  that, so a model it can't find counts as unknown, not as embedding-only.
 *  Nothing on screen says when this check fails, so the global toast still does. */
export async function isEmbeddingOnly(name: string, signal: AbortSignal): Promise<boolean> {
  const base = name.split(":")[0];
  const { models } = await get<{ models: LibraryModel[] }>(`?q=${encodeURIComponent(base)}`, { signal }).catch(() => ({ models: [] }));
  const badges = models.find((model) => model.name === base)?.badges ?? [];
  return badges.includes("embedding") && !badges.includes("tools") && !badges.includes("thinking");
}
