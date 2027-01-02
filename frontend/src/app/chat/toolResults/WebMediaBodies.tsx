"use client";

/**
 * Readable bodies for web and media tools (TASK-2622): search results as
 * linked rows, crawled pages as title and excerpt, and attachments, speech
 * and images as the media itself.
 */

import React, { useState } from "react";
import ImageLightbox, { type LightboxSlide } from "../ImageLightbox";
import type { ToolResultBodyProps } from "./bodyProps";
import { BAD, GOOD, LABEL, PILL, ParsedResultBody, TEXT } from "./ResultBodyParts";
import { ExternalUrl } from "./BrowserBodies";
import { ShieldAlert } from "lucide-react";
import { clip, isUntrustedResult, plural } from "./parse";
import { ShowMore, TextBlock } from "./ReadableFields";
import { ExternalMarkdown } from "@/lib/MarkdownRenderer";
import {
  parseAttachment, parseCrawlPage, parseGeneratedImage, parseSpeech, parseWebSearch, readablePageText, type FetchView, type PageView, type SearchView,
} from "./webMediaResults";
import { useShowAll } from "../toolFullView";

/**
 * TASK-3096: image thumbnails open the in-app viewer. A link to the raw image
 * would, in the phone app, replace the whole app with it and no way back.
 */
export function ViewerThumbs({ slides, thumbs, className, imgClassName, label }: {
  slides: LightboxSlide[];
  thumbs: string[];
  className: string;
  imgClassName: string;
  label: (index: number) => string;
}) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      {slides.map((slide, index) => (
        <button key={`${index}:${slide.src}`} type="button" aria-label={label(index)}
          onClick={(event) => { event.stopPropagation(); setOpen(index); }}
          className={`cursor-zoom-in ${className}`}>
          <img src={thumbs[index] ?? slide.src} alt={slide.alt} loading="lazy" className={imgClassName} draggable={false} />
        </button>
      ))}
      {open !== null && <ImageLightbox slides={slides} index={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Small provenance marker for a result that came from outside (TASK-3714). */
export function ExternalMarker({ raw }: { raw: unknown }) {
  if (!isUntrustedResult(raw)) return null;
  return (
    <span className="ml-1 inline-flex shrink-0 items-center gap-1 text-caption text-white/55" title="Untrusted content from an external website" data-tool-external="1">
      <ShieldAlert className="h-3 w-3 text-amber-300/80" aria-hidden />External
    </span>
  );
}

/** Longest page text shown before "Show all". */
const PAGE_PREVIEW = 4000;

/** Written text from the web, formatted. A long page starts as its beginning. */
export function WebProse({ text, baseUrl, limit = Infinity }: { text: string; baseUrl?: string; limit?: number }) {
  const { all, fixed, toggle } = useShowAll();
  const long = text.length > limit;
  // Cut at a line end, so no link or emphasis is split.
  const shown = long && !all ? text.slice(0, Math.max(text.lastIndexOf("\n", limit), limit / 2)) : text;
  return (
    <div className="min-w-0" data-web-prose="1">
      <ExternalMarkdown content={shown} baseUrl={baseUrl}
        className="markdown-body chat-markdown chat-compact text-tool leading-[1.5] text-white/85" />
      {long && !fixed && <ShowMore label={all ? "Show less" : `Show all (${text.length.toLocaleString()} characters)`} onClick={toggle} />}
    </div>
  );
}

/** What Claude's WebFetch brought back, under the page's address. */
export function FetchedView({ view, url }: { view: FetchView; url?: string }) {
  return (
    <>
      {url && <ExternalUrl url={url} />}
      {view.kind === "notice"
        ? <p className={`${TEXT} whitespace-pre-line`}>{view.text}</p>
        : view.text
          ? <WebProse text={view.text} baseUrl={url} limit={view.kind === "page" ? PAGE_PREVIEW : undefined} />
          : <p className="text-caption text-white/50">The page had no text.</p>}
    </>
  );
}

/** The written answer, then the pages it came from. */
export function SearchResults({ view, expanded }: { view: SearchView; expanded: boolean }) {
  return (
    <>
      {view.answer && <WebProse text={view.answer} />}
      {view.hits.length === 0 ? !view.answer && <p className="text-caption text-white/50">{view.problem ?? "No results."}</p> : (
        // The 96px live preview fits one whole result; min-h keeps the footer below its cut.
        <ol className="min-w-0 space-y-1.5 [.tool-auto-preview_&]:min-h-24">
          {view.hits.map((hit, index) => (
            <li key={`${index}:${hit.url}`} className={`min-w-0 space-y-0.5 ${index > 0 ? "[.tool-auto-preview_&]:hidden" : ""}`}>
              <ExternalUrl url={hit.url}><span className="font-medium [.tool-auto-preview_&]:line-clamp-1">{hit.title}</span></ExternalUrl>
              <span className="block truncate text-caption text-white/60">{[hostOf(hit.url), hit.facts].filter(Boolean).join(" · ")}</span>
              {hit.snippet && <p className={`${TEXT} text-white/70 ${expanded ? "" : "line-clamp-2 [.tool-auto-preview_&]:line-clamp-1"}`}>{hit.snippet}</p>}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export function WebSearchResultBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseWebSearch}
      labelExtra={(view, raw) => <>
        {view.hits.length > 0 && <span className="text-caption text-white/60">{plural(view.hits.length, "result")}</span>}
        <ExternalMarker raw={raw} />
      </>}
      notes={(view) => (view.providers.length ? [`Searched with ${view.providers.join(", ")}.`] : [])}>
      {(view) => <SearchResults view={view} expanded={expanded} />}
    </ParsedResultBody>
  );
}

function CrawledPage({ page, expanded, excerpt }: { page: PageView; expanded: boolean; excerpt: number }) {
  const text = readablePageText(page.markdown);
  return (
    <>
      {page.title && <p className="text-tool font-medium text-white/90">{page.title}</p>}
      {page.url && <ExternalUrl url={page.url} />}
      {/* TASK-3605: a page is an excerpt first, even opened; the rest on demand. */}
      {expanded
        ? <TextBlock text={text} preview={excerpt} className="text-white/75" />
        : <p className={`${TEXT} whitespace-pre-wrap text-white/75 line-clamp-6`}>{clip(text, excerpt)}</p>}
    </>
  );
}

export function CrawlPageBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseCrawlPage}
      labelExtra={(_view, raw) => <ExternalMarker raw={raw} />}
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
                <ViewerThumbs
                  slides={images.map((item) => ({ src: item.url, original: item.url, alt: view.ref ? `Attachment from ${view.ref}` : "Attachment" }))}
                  thumbs={images.map((item) => item.thumb ?? item.url)}
                  label={(index) => images.length > 1 ? `Open attachment ${index + 1} of ${images.length}` : "Open attachment"}
                  className="block overflow-hidden rounded-lg border border-white/10 hover:border-white/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60"
                  imgClassName="block max-h-[160px] max-w-[200px] object-cover" />
              </div>
            )}
            {others.length > 0 && (
              <ul className="min-w-0 space-y-0.5">
                {others.map((item, index) => (
                  <li key={`${index}:${item.ref}`} className="flex min-w-0 items-start gap-1.5 text-tool">
                    <span className={`${PILL} ${item.kind === "failed" ? BAD : GOOD}`}>{item.kind === "failed" ? "failed" : "loaded"}</span>
                    <span className="min-w-0">
                      <span className="block break-all text-white/75">{item.ref}</span>
                      <span className="block text-caption text-white/60">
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
            <ViewerThumbs
              slides={[{ src: view.url, original: `${view.url}/full`, alt: "Generated image" }]}
              thumbs={[`${view.url}/thumb`]}
              label={() => "Open generated image"}
              className="block w-fit overflow-hidden rounded-lg border border-white/10 hover:border-white/25"
              imgClassName="block max-h-[200px] max-w-[240px] object-cover" />
          )}
          {/* Opened, the request above already shows the prompt (TASK-3605). */}
          {view.prompt && !expanded && <p className={`${TEXT} text-white/75 line-clamp-3`}>{view.prompt}</p>}
          {view.revised && view.revised !== view.prompt && (
            <section className="min-w-0 space-y-0.5"><h4 className={LABEL}>Revised prompt</h4><p className={TEXT}>{view.revised}</p></section>
          )}
        </>
      )}
    </ParsedResultBody>
  );
}
