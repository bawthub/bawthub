"use client";

import { ApiError } from "@/lib/apiClient";
import { ChevronLeft, ChevronRight, Download, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import {
  contextLabel, isEmbeddingOnly, libraryTarget, libraryVersions, matchVersions, searchLibrary, versionOnServer, versionTag,
  type LibraryModel, type LibraryTarget, type LibraryVersions,
} from "./ollamaLibrary";

const SEARCH_DELAY_MS = 300;

type Answer =
  | { kind: "models"; models: LibraryModel[] }
  | { kind: "versions"; found: LibraryVersions; embeddingOnly: boolean }
  | { kind: "missing" | "unavailable"; message: string };

async function lookUp(target: LibraryTarget, signal: AbortSignal): Promise<Answer> {
  try {
    if (target.kind === "versions") {
      const [found, embeddingOnly] = await Promise.all([libraryVersions(target.value, signal), isEmbeddingOnly(target.value, signal)]);
      return { kind: "versions", found, embeddingOnly };
    }
    const models = await searchLibrary(target.value, signal);
    return models.length ? { kind: "models", models } : { kind: "missing", message: `Ollama's library has no model matching "${target.value}".` };
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404) return { kind: "missing", message: reason.message };
    return { kind: "unavailable", message: reason instanceof Error ? reason.message : "Couldn't search Ollama's library." };
  }
}

const downloadClass = "inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-cyan-300/35 bg-cyan-400/10 px-3 text-body font-medium text-cyan-100 enabled:hover:bg-cyan-400/20 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40";
const linkClass = "inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-caption text-white/70 hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300";

/** The "From Ollama's library" group under the models already on the server (TASK-3715). */
export function OllamaLibraryResults({ query, pulled, fallbackName, busy, error, onDownload }: {
  query: string;
  /** Model ids already on the server. */
  pulled: readonly string[];
  /** Offered by name only when the library can't be read. */
  fallbackName: string | null;
  /** A download is running. */
  busy: boolean;
  error: string | null;
  onDownload: (name: string, contextLength: number | null) => void;
}) {
  // A model opened from the results; typing again returns to searching.
  const [opened, setOpened] = useState<{ name: string; query: string } | null>(null);
  const openedName = opened?.query === query ? opened.name : null;
  const target = openedName ? { kind: "versions" as const, value: openedName } : libraryTarget(query);
  const kind = target?.kind;
  const value = target?.value;
  const key = `${kind}:${value}`;
  const [latest, setLatest] = useState<{ key: string; answer: Answer } | null>(null);

  useEffect(() => {
    if (!kind || !value) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void lookUp({ kind, value }, controller.signal).then((answer) => {
        if (!controller.signal.aborted) setLatest({ key: `${kind}:${value}`, answer });
      });
    }, openedName ? 0 : SEARCH_DELAY_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [kind, value, openedName]);

  if (!target) return null;
  const loading = latest?.key !== key;
  // Earlier search matches stay up while the next search runs, so the list doesn't flash.
  const answer = !loading || (latest?.answer.kind === "models" && kind === "search") ? latest?.answer ?? null : null;

  // Zero own width: the dialog sizes to its content, so long descriptions would widen it.
  return (
    <section aria-label="From Ollama's library" className="w-0 min-w-full border-t border-white/[0.08] pt-1 first:border-t-0 first:pt-0">
      <div className="flex min-h-9 items-center gap-2 px-3">
        <h3 className="text-caption font-medium text-white/60">From Ollama&apos;s library</h3>
        {loading ? <Loader2 role="status" aria-label="Searching Ollama's library" className="h-3.5 w-3.5 animate-spin text-white/50" /> : null}
      </div>
      {error ? <p role="alert" className="px-3 pb-2 text-body text-red-300/80 [overflow-wrap:anywhere]">{error}</p> : null}
      {openedName ? <button type="button" autoFocus onClick={() => setOpened(null)} className={linkClass}><ChevronLeft className="h-4 w-4" />Back to results</button> : null}
      {answer?.kind === "models" ? answer.models.map((model) => (
        <button key={model.name} type="button" onClick={() => setOpened({ name: model.name, query })}
          className="flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300">
          <span className="min-w-0 flex-1">
            <span className="block text-reading font-semibold leading-snug text-white/90 [overflow-wrap:anywhere]">{model.name}</span>
            {model.description ? <span className="line-clamp-2 text-caption text-white/60">{model.description}</span> : null}
            {model.badges.length ? <span className="block text-caption text-white/50">{model.badges.join(" · ")}</span> : null}
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-white/45" />
        </button>
      )) : answer?.kind === "versions" ? (
        <Versions found={answer.found} embeddingOnly={answer.embeddingOnly} pulled={pulled} busy={busy} onDownload={onDownload}
          onShowAll={() => setOpened({ name: answer.found.name, query })} />
      ) : answer ? (
        <div className="flex flex-col items-center gap-3 px-3 py-5 text-center">
          <p role="status" className="max-w-full text-body text-white/75 [overflow-wrap:anywhere]">{answer.message}</p>
          {answer.kind === "unavailable" && fallbackName ? (
            <button type="button" disabled={busy} onClick={() => onDownload(fallbackName, null)} className={`${downloadClass} max-w-full py-2`}>
              <Download className="h-4 w-4 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">Download {fallbackName}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function Versions({ found, embeddingOnly, pulled, busy, onDownload, onShowAll }: {
  found: LibraryVersions;
  /** The model can't chat, so it can't be added once downloaded. */
  embeddingOnly: boolean;
  pulled: readonly string[];
  busy: boolean;
  onDownload: (name: string, contextLength: number | null) => void;
  onShowAll: () => void;
}) {
  const { exact, versions } = matchVersions(found);
  return (
    <>
      {embeddingOnly ? <p role="status" className="px-3 pb-2 text-body text-white/75">Embeddings only — not for chat</p> : null}
      {found.tag && !exact ? <p role="status" className="px-3 pb-2 text-body text-white/75 [overflow-wrap:anywhere]">{found.name} has no version named {found.tag}. {versions.length < found.versions.length ? "These are close:" : "It has these:"}</p> : null}
      <ul>
        {versions.map((version) => {
          const tag = versionTag(version, found.tag);
          const name = `${found.name}:${tag}`;
          const others = version.tags.filter((item) => item !== tag);
          const details = [version.size, version.context_length ? contextLabel(version.context_length) : null, version.input,
            others.length ? `also ${others.join(", ")}` : null].filter(Boolean).join(" · ");
          return (
            <li key={name} className="flex min-h-14 items-center gap-3 rounded-lg px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-reading font-semibold leading-snug text-white/90 [overflow-wrap:anywhere]">{name}</span>
                <span className="block text-caption text-white/60 [overflow-wrap:anywhere]">{details}</span>
              </span>
              {versionOnServer(found.name, version, pulled) ? <span className="shrink-0 text-caption text-white/60">On this server</span>
                : embeddingOnly ? null : version.size ? <button type="button" disabled={busy} aria-label={`Download ${name}`} onClick={() => onDownload(name, version.context_length)} className={downloadClass}><Download className="h-4 w-4" />Download</button>
                  : <span className="shrink-0 text-caption text-white/60">Cloud only</span>}
            </li>
          );
        })}
      </ul>
      {versions.length < found.versions.length ? <button type="button" onClick={onShowAll} className={linkClass}>Show all versions of {found.name}<ChevronRight className="h-4 w-4" /></button> : null}
    </>
  );
}
