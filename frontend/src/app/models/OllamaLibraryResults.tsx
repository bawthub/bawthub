"use client";

import { ApiError } from "@/lib/apiClient";
import { ChevronDown, ChevronLeft, ChevronRight, Download, ExternalLink, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import {
  contextLabel, isEmbeddingOnly, libraryTarget, libraryVersions, matchVersions, searchLibrary, SOURCE_NAME, versionOnServer, versionTag,
  type LibraryModel, type LibrarySource, type LibraryTarget, type LibraryVersion, type LibraryVersions,
} from "./ollamaLibrary";

const SEARCH_DELAY_MS = 300;
const SOURCES: readonly LibrarySource[] = ["ollama", "huggingface"];
/** Matches shown before "Show all" while both sources have some, so the second isn't lost below the first. */
const FIRST_MATCHES = 5;

type Answer =
  | { kind: "models"; models: LibraryModel[] }
  | { kind: "versions"; found: LibraryVersions; embeddingOnly: boolean }
  | { kind: "missing" | "unavailable"; message: string };

async function lookUp(target: LibraryTarget, source: LibrarySource, access: string, signal: AbortSignal): Promise<Answer> {
  try {
    if (target.kind === "versions") {
      const [found, embeddingOnly] = await Promise.all([libraryVersions(target.value, access, signal),
        source === "ollama" ? isEmbeddingOnly(target.value, signal) : false]);
      return { kind: "versions", found, embeddingOnly };
    }
    const models = await searchLibrary(target.value, source, signal);
    if (models.length) return { kind: "models", models };
    return { kind: "missing", message: source === "ollama" ? `Ollama's library has no model matching "${target.value}".`
      : `Hugging Face has no chat model for Ollama matching "${target.value}".` };
  } catch (reason) {
    if (reason instanceof ApiError && (reason.status === 404 || reason.status === 400)) return { kind: "missing", message: reason.message };
    return { kind: "unavailable", message: reason instanceof Error ? reason.message : `Couldn't search ${SOURCE_NAME[source]}.` };
  }
}

const downloadClass = "inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-cyan-300/35 bg-cyan-400/10 px-3 text-body font-medium text-cyan-100 enabled:hover:bg-cyan-400/20 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40";
const linkClass = "inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-caption text-white/70 hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300";

interface ResultsProps {
  query: string;
  /** The Ollama server a download goes to. */
  access: string;
  /** Model ids already on the server. */
  pulled: readonly string[];
  /** Offered by name only when the library can't be read. */
  fallbackName: string | null;
  /** A download is running. */
  busy: boolean;
  error: string | null;
  onDownload: (name: string, contextLength: number | null) => void;
}

/**
 * What can be downloaded, under the models already on the server: a group from
 * Ollama's library (TASK-3715) and one from Hugging Face (TASK-5064). Each
 * loads and fails on its own.
 */
export function OllamaLibraryResults({ error, fallbackName, ...props }: ResultsProps) {
  // A model opened from the results; typing again returns to searching.
  const [opened, setOpened] = useState<{ source: LibrarySource; name: string; query: string } | null>(null);
  const current = opened?.query === props.query ? opened : null;
  const shown = SOURCES.filter((source) => libraryTarget(props.query, source));
  if (!shown.length) return null;
  // Zero own width: the dialog sizes to its content, so long descriptions would widen it.
  return (
    <div className="w-0 min-w-full border-t border-white/[0.08] pt-1 first:border-t-0 first:pt-0">
      {error ? <p role="alert" className="px-3 py-2 text-body text-red-300/80 [overflow-wrap:anywhere]">{error}</p> : null}
      {shown.map((source) => (
        <SourceResults key={source} source={source} {...props} hidden={current !== null && current.source !== source}
          openedName={current?.source === source ? current.name : null} shorten={shown.length > 1}
          fallbackName={source === "ollama" ? fallbackName : null}
          onOpen={(name) => setOpened(name ? { source, name, query: props.query } : null)} />
      ))}
    </div>
  );
}

function SourceResults({ source, query, access, pulled, fallbackName, busy, onDownload, openedName, onOpen, hidden, shorten }: Omit<ResultsProps, "error"> & {
  source: LibrarySource;
  openedName: string | null;
  onOpen: (name: string | null) => void;
  /** A model from the other source is open. */
  hidden: boolean;
  shorten: boolean;
}) {
  const target = openedName ? { kind: "versions" as const, value: openedName } : libraryTarget(query, source);
  const kind = target?.kind;
  const value = target?.value;
  const key = `${kind}:${value}`;
  const [latest, setLatest] = useState<{ key: string; answer: Answer } | null>(null);
  const [allFor, setAllFor] = useState<string | null>(null);

  useEffect(() => {
    if (!kind || !value) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void lookUp({ kind, value }, source, access, controller.signal).then((answer) => {
        if (!controller.signal.aborted) setLatest({ key: `${kind}:${value}`, answer });
      });
    }, openedName ? 0 : SEARCH_DELAY_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [kind, value, openedName, source, access]);

  const loading = latest?.key !== key;
  // Earlier search matches stay up while the next search runs, so the list doesn't flash.
  const answer = !loading || (latest?.answer.kind === "models" && kind === "search") ? latest?.answer ?? null : null;
  const models = answer?.kind === "models" ? answer.models : [];
  const matches = shorten && allFor !== query ? models.slice(0, FIRST_MATCHES) : models;

  return (
    <section hidden={hidden} aria-label={`From ${SOURCE_NAME[source]}`}>
      <div className="flex min-h-9 items-center gap-2 px-3">
        <h3 className="text-caption font-medium text-white/60">From {SOURCE_NAME[source]}</h3>
        {loading ? <Loader2 role="status" aria-label={`Searching ${SOURCE_NAME[source]}`} className="h-3.5 w-3.5 animate-spin text-white/50" /> : null}
      </div>
      {openedName ? <button type="button" autoFocus onClick={() => onOpen(null)} className={linkClass}><ChevronLeft className="h-4 w-4" />Back to results</button> : null}
      {matches.map((model) => (
        <button key={model.name} type="button" onClick={() => onOpen(source === "huggingface" ? `huggingface.co/${model.name}` : model.name)}
          className="flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300">
          <span className="min-w-0 flex-1">
            <span className="block text-reading font-semibold leading-snug text-white/90 [overflow-wrap:anywhere]">{model.name}</span>
            {model.description ? <span className="line-clamp-2 text-caption text-white/60">{model.description}</span> : null}
            {model.badges.length ? <span className="block text-caption text-white/50">{model.badges.join(" · ")}</span> : null}
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-white/45" />
        </button>
      ))}
      {matches.length < models.length ? <button type="button" onClick={() => setAllFor(query)} className={linkClass}>Show all {models.length} from {SOURCE_NAME[source]}<ChevronDown className="h-4 w-4" /></button> : null}
      {answer?.kind === "versions" ? (
        <Versions found={answer.found} embeddingOnly={answer.embeddingOnly} pulled={pulled} busy={busy} onDownload={onDownload}
          onShowAll={() => onOpen(answer.found.name)} />
      ) : answer && answer.kind !== "models" ? (
        <div className="flex flex-col items-start gap-2 px-3 pb-3">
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

const fitText = ({ fits }: LibraryVersion) => (fits === undefined ? null : fits ? "fits the graphics card" : "too big for the graphics card");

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
  const title = found.name.replace(/^huggingface\.co\//, "");
  return (
    <>
      {embeddingOnly ? <p role="status" className="px-3 pb-2 text-body text-white/75">Embeddings only — not for chat</p> : null}
      {versions.some((version) => version.label) ? <p className="px-3 pb-1 text-reading font-semibold leading-snug text-white/90 [overflow-wrap:anywhere]">{title}</p> : null}
      {found.notice ? (
        <div className="px-3 pb-2 text-body text-amber-100 [overflow-wrap:anywhere]">
          <p>{found.notice.text}</p>
          <a href={found.notice.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-cyan-300">Open the model&apos;s page<ExternalLink className="h-3.5 w-3.5" /></a>
        </div>
      ) : null}
      {found.tag && !exact ? <p role="status" className="px-3 pb-2 text-body text-white/75 [overflow-wrap:anywhere]">{title} has no version named {found.tag}. {versions.length < found.versions.length ? "These are close:" : "It has these:"}</p> : null}
      <ul>
        {[...versions.filter((version) => version.suggested), ...versions.filter((version) => !version.suggested)].map((version) => {
          const tag = versionTag(version, found.tag);
          const name = `${found.name}:${tag}`;
          const shownName = version.label ?? name;
          const others = version.tags.filter((item) => item !== tag);
          const details = [version.size, fitText(version), version.context_length ? contextLabel(version.context_length) : null, version.input,
            others.length ? `also ${others.join(", ")}` : null].filter(Boolean).join(" · ");
          return (
            <li key={name} className="flex min-h-14 items-center gap-3 rounded-lg px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-reading font-semibold leading-snug text-white/90 [overflow-wrap:anywhere]">{shownName}{version.suggested ? <span className="ml-2 inline-block rounded-md bg-cyan-400/10 px-1.5 align-[1px] text-caption font-medium text-cyan-100">Suggested</span> : null}</span>
                <span className="block text-caption text-white/60 [overflow-wrap:anywhere]">{details}</span>
              </span>
              {versionOnServer(found.name, version, pulled) ? <span className="shrink-0 text-caption text-white/60">On this server</span>
                : embeddingOnly ? null : version.size ? <button type="button" disabled={busy} aria-label={`Download ${version.label ? `${title} ${version.label}` : name}`} onClick={() => onDownload(name, version.context_length)} className={downloadClass}><Download className="h-4 w-4" />Download</button>
                  : <span className="shrink-0 text-caption text-white/60">Cloud only</span>}
            </li>
          );
        })}
      </ul>
      {versions.length < found.versions.length ? <button type="button" onClick={onShowAll} className={linkClass}>Show all versions of {title}<ChevronRight className="h-4 w-4" /></button> : null}
    </>
  );
}
