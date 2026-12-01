"use client";

/**
 * Readable bodies for web, memory and media tools (TASK-2622): search
 * results as linked rows, crawled pages as title and excerpt, memories as
 * fact rows, and attachments, speech and images as the media itself.
 */

import React from "react";
import type { ToolResultBodyProps } from "./registry";
import { BAD, BotSlug, GOOD, LABEL, PILL, ParsedResultBody, TEXT, When } from "./ResultBodyParts";
import { ExternalUrl } from "./BrowserBodies";
import { clip, plural } from "./parse";
import {
  memoryWriteVerb, parseAttachment, parseCrawlPage, parseGeneratedImage, parseMemoryList, parseMemoryWrite,
  parseSpeech, parseWebSearch, type MemoryRow, type PageView,
} from "./webMediaResults";

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function WebSearchResultBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseWebSearch}
      notes={(view) => (view.providers.length ? [`Searched with ${view.providers.join(", ")}.`] : [])}>
      {(view) => view.hits.length === 0 ? <p className="text-caption text-white/50">No results.</p> : (
        <ol className="min-w-0 space-y-1.5">
          {view.hits.map((hit, index) => (
            <li key={`${index}:${hit.url}`} className="min-w-0 space-y-0.5">
              <ExternalUrl url={hit.url}><span className="font-medium">{hit.title}</span></ExternalUrl>
              <span className="block truncate text-caption text-white/40">{hostOf(hit.url)}</span>
              {hit.snippet && <p className={`${TEXT} text-white/70 ${expanded ? "" : "line-clamp-2"}`}>{hit.snippet}</p>}
            </li>
          ))}
        </ol>
      )}
    </ParsedResultBody>
  );
}

function CrawledPage({ page, expanded, excerpt }: { page: PageView; expanded: boolean; excerpt: number }) {
  return (
    <>
      {page.title && <p className="text-tool font-medium text-white/90">{page.title}</p>}
      {page.url && <ExternalUrl url={page.url} />}
      <p className={`${TEXT} whitespace-pre-wrap text-white/75 ${expanded ? "" : "line-clamp-6"}`}>
        {expanded ? page.markdown : clip(page.markdown, excerpt)}
      </p>
    </>
  );
}

export function CrawlPageBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseCrawlPage}
      notes={(view) => [`${view.pages.reduce((sum, page) => sum + page.markdown.length, 0).toLocaleString()} characters of page text.`]}>
      {(view) => view.pages.length === 1 ? <CrawledPage page={view.pages[0]} expanded={expanded} excerpt={900} /> : (
        <ol className="min-w-0 space-y-2">
          {view.pages.map((page, index) => (
            <li key={`${index}:${page.url ?? ""}`} className="min-w-0 space-y-0.5 border-l border-white/[0.08] pl-2">
              <CrawledPage page={page} expanded={expanded} excerpt={300} />
            </li>
          ))}
        </ol>
      )}
    </ParsedResultBody>
  );
}

function MemoryLine({ row, expanded }: { row: MemoryRow; expanded: boolean }) {
  return (
    <li className="min-w-0 space-y-0.5 rounded px-1.5 py-1">
      <p className={`${TEXT} ${expanded ? "" : "line-clamp-3"}`}>{row.content}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-white/45">
        {row.source && <BotSlug slug={row.source} />}
        {row.importance != null && <span className="tabular-nums">importance {row.importance.toFixed(2)}</span>}
        {row.score != null && <span className="tabular-nums">match {Math.round(row.score * 100)}%</span>}
        {row.tags.map((tag) => <span key={tag} className="rounded border border-white/10 px-1 text-white/55">{tag}</span>)}
        <When at={row.createdAt ? `${row.createdAt}${/[zZ]|[+-]\d\d:?\d\d$/.test(row.createdAt) ? "" : "Z"}` : undefined} />
      </div>
    </li>
  );
}

export function MemoryListBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseMemoryList}>
      {(rows) => rows.length === 0 ? <p className="text-caption text-white/50">No memories found.</p> : (
        <ul className="min-w-0 divide-y divide-white/[0.04]">
          {rows.map((row) => <MemoryLine key={row.id} row={row} expanded={expanded} />)}
        </ul>
      )}
    </ParsedResultBody>
  );
}

export function MemoryWriteBody({ call, expanded, fallback }: ToolResultBodyProps) {
  const verb = memoryWriteVerb(call.name);
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseMemoryWrite}>
      {(row) => (
        <section className="min-w-0 space-y-0.5">
          <h4 className={LABEL}>{verb}</h4>
          <ul className="min-w-0"><MemoryLine row={row} expanded /></ul>
        </section>
      )}
    </ParsedResultBody>
  );
}

function kb(bytes: number | undefined): string | null {
  return bytes != null ? `${Math.max(1, Math.round(bytes / 1024)).toLocaleString()} KB` : null;
}

export function AttachmentBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseAttachment}
      notes={(view) => (view.omitted ? [`${plural(view.omitted, "more image")} not loaded; the call's image limit was reached.`] : [])}>
      {(view) => {
        const images = view.items.filter((item) => item.kind === "image");
        const others = view.items.filter((item) => item.kind !== "image");
        if (view.items.length === 0) return <p className="text-caption text-white/50">{view.note ? `No images: ${view.note}.` : "No images."}</p>;
        return (
          <>
            {images.length > 0 && (
              <div className="flex min-w-0 flex-wrap gap-2">
                {images.map((item, index) => (
                  <a key={`${index}:${item.url}`} href={item.url} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}
                    className="block overflow-hidden rounded-lg border border-white/10 hover:border-white/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60"
                    aria-label="Open attachment">
                    <img src={item.thumb ?? item.url} alt={view.ref ? `Attachment from ${view.ref}` : "Attachment"} loading="lazy"
                      className="block max-h-[160px] max-w-[200px] object-cover" draggable={false} />
                  </a>
                ))}
              </div>
            )}
            {others.length > 0 && (
              <ul className="min-w-0 space-y-0.5">
                {others.map((item, index) => (
                  <li key={`${index}:${item.ref}`} className="flex min-w-0 items-start gap-1.5 text-tool">
                    <span className={`${PILL} ${item.kind === "failed" ? BAD : GOOD}`}>{item.kind === "failed" ? "failed" : "loaded"}</span>
                    <span className="min-w-0">
                      <span className="block break-all text-white/75">{item.ref}</span>
                      <span className="block text-caption text-white/45">
                        {item.kind === "failed" ? item.error : [kb(item.bytes), "sent to the bot; not previewed here"].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        );
      }}
    </ParsedResultBody>
  );
}

export function SpeechBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseSpeech}>
      {(view) => (
        <div className="min-w-0 space-y-1" onClick={(event) => event.stopPropagation()}>
          <audio controls preload="none" src={view.url} className="h-9 w-full max-w-md" />
          <p className="text-caption text-white/50">
            {[view.voice, view.seconds != null ? `${view.seconds.toFixed(1)} s` : null].filter(Boolean).join(" · ")}
          </p>
        </div>
      )}
    </ParsedResultBody>
  );
}

export function GeneratedImageBody({ call, expanded, fallback }: ToolResultBodyProps) {
  // The card already shows stamped images inline; only show one here when none was stamped.
  const stamped = (call.attachments?.length ?? 0) > 0;
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseGeneratedImage}
      notes={(view) => (view.model || view.provider ? [`Made with ${[view.provider, view.model].filter(Boolean).join(" ")}.`] : [])}>
      {(view) => (
        <>
          {!stamped && (
            <a href={view.url} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}
              className="block w-fit overflow-hidden rounded-lg border border-white/10 hover:border-white/25">
              <img src={`${view.url}/thumb`} alt="Generated image" loading="lazy" className="block max-h-[200px] max-w-[240px] object-cover" draggable={false} />
            </a>
          )}
          {view.prompt && <p className={`${TEXT} text-white/75 ${expanded ? "" : "line-clamp-3"}`}>{view.prompt}</p>}
          {view.revised && view.revised !== view.prompt && (
            <section className="min-w-0 space-y-0.5"><h4 className={LABEL}>Revised prompt</h4><p className={TEXT}>{view.revised}</p></section>
          )}
        </>
      )}
    </ParsedResultBody>
  );
}
