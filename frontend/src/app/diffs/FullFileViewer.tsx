"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { RotateCw, WrapText, X } from "lucide-react";
import { splitDiffPath } from "./document";
import FullFileText from "./FullFileText";
import type { FullFileSource } from "./fullFileSource";
import { busyClick } from "@/lib/pressFeedback";

const ACTION = "flex h-11 min-w-11 shrink-0 items-center justify-center rounded-lg px-2 text-white/70 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400";

/** Source-neutral, read-only content owner. Used unchanged in a pane and popup. */
export default function FullFileViewer({ source, titleId, onClose, back, folders }: {
  source: FullFileSource; titleId?: string; onClose?: () => void;
  /** Above the name: the way back to what this file covers. */
  back?: ReactNode;
  /** The file's folders as links; the title is then just its name. */
  folders?: ReactNode;
}) {
  const [wrap, setWrap] = useState(true);
  const query = useQuery({
    queryKey: ["full-file", source.key],
    queryFn: ({ signal }) => source.load(signal),
    staleTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  const content = query.data;
  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col bg-slate-950" aria-label="Full-file viewer">
      <header className="shrink-0 border-b border-sky-200/15 bg-slate-800/60 px-3 py-2">
        <div className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1">
            {back}
            <h2 id={titleId} className="break-all font-mono text-reading font-semibold text-white/90">{folders ? splitDiffPath(source.path).basename : source.path}</h2>
            {folders}
            <p className="mt-1 break-words text-caption text-sky-100/70">{source.label}</p>
          </div>
          <button type="button" className={ACTION} aria-label="Refresh full file" title="Refresh full file" onClick={(event) => busyClick(event, () => query.refetch())}>
            <RotateCw aria-hidden className={`h-4 w-4 ${query.isFetching ? "animate-spin motion-reduce:animate-none" : ""}`} />
          </button>
          <button type="button" className={ACTION} aria-label="Wrap file lines" title="Wrap file lines" aria-pressed={wrap} onClick={() => setWrap((v) => !v)}>
            <WrapText aria-hidden className="h-4 w-4" />
          </button>
          {onClose && <button type="button" className={ACTION} aria-label="Close full file" title="Close full file" onClick={onClose}><X aria-hidden className="h-4 w-4" /></button>}
        </div>
      </header>
      {content?.kind === "text" && content.truncated && (
        <p role="status" className="shrink-0 border-b border-amber-400/20 bg-amber-400/10 px-3 py-2 text-body text-amber-200">
          Partial file — this version was truncated. Filesystem reads are limited to 1 MB; saved versions may have a smaller capture limit.
        </p>
      )}
      <div className="min-h-0 min-w-0 flex-1 overflow-auto" key={source.key}>
        {query.isPending && <p role="status" className="p-6 text-body text-white/60">Loading full file…</p>}
        {query.isError && <p role="alert" className="p-6 text-body text-rose-200">Full file unavailable. {query.error instanceof Error ? query.error.message : "Unable to load this version."}</p>}
        {content?.kind === "unavailable" && <p role="status" className="p-6 text-body text-white/70">{content.reason}</p>}
        {content?.kind === "binary" && <p className="p-6 text-body text-white/60">Binary file — text preview is not supported.</p>}
        {content?.kind === "text" && (content.truncated && !content.text.length
          ? <p role="status" className="p-6 text-body text-white/70">File contents omitted because this version exceeded the available capture limit.</p>
          : <FullFileText key={source.key} text={content.text} path={source.path} wrap={wrap} />)}
      </div>
    </section>
  );
}
