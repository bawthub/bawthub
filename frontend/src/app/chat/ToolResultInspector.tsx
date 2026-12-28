"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PopupShell } from "@/lib/ui";
import { Check, Copy, Download, Loader2, WrapText, X } from "lucide-react";
import { copyToClipboard } from "@/lib/clipboard";
import { busyClick } from "@/lib/pressFeedback";
import {
  copyCompleteToolResult,
  fetchToolResultPage,
  rawToolResultUrl,
  ToolResultUnavailableError,
  type ToolResultMeta,
} from "./activity/toolResultApi";

const MONO =
  "font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]";

interface ToolResultInspectorProps {
  meta: ToolResultMeta;
  botId: string;
  userId: string;
  title: string;
  onClose: () => void;
}

function formatCount(value: number | undefined, unit: string): string | null {
  return value == null ? null : `${value.toLocaleString()} ${unit}`;
}

/** Complete JSON reads indented; anything else is shown as stored. */
export function prettyJson(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return text;
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export default function ToolResultInspector({
  meta,
  botId,
  userId,
  title,
  onClose,
}: ToolResultInspectorProps) {
  const loadAbortRef = useRef<AbortController | null>(null);
  const copyAbortRef = useRef<AbortController | null>(null);
  const [content, setContent] = useState("");
  const [nextOffset, setNextOffset] = useState<number | null>(0);
  const [loading, setLoading] = useState(false);
  const [copyingFull, setCopyingFull] = useState(false);
  const [copied, setCopied] = useState<"loaded" | "full" | null>(null);
  const [wrap, setWrap] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const recordId = meta.recordId;
  const hasScope = Boolean(botId && userId);
  const shown = useMemo(() => (nextOffset == null ? prettyJson(content) : content), [content, nextOffset]);

  const close = useCallback(() => {
    loadAbortRef.current?.abort();
    copyAbortRef.current?.abort();
    onClose();
  }, [onClose]);

  const loadPage = useCallback(async (offset: number) => {
    if (recordId == null || !meta.available || !hasScope) {
      setUnavailable(true);
      setNextOffset(null);
      return;
    }
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchToolResultPage(recordId, botId, userId, offset, controller.signal);
      setContent((current) => offset === 0 ? page.content : `${current}${page.content}`);
      setNextOffset(page.nextOffset);
    } catch (loadError) {
      if (isAbort(loadError)) return;
      if (loadError instanceof ToolResultUnavailableError) {
        setUnavailable(true);
        setNextOffset(null);
      } else {
        setError(loadError instanceof Error ? loadError.message : "Failed to load output");
      }
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
        setLoading(false);
      }
    }
  }, [botId, hasScope, meta.available, recordId, userId]);

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void loadPage(0), 0);
    return () => {
      window.clearTimeout(initialLoad);
      loadAbortRef.current?.abort();
      copyAbortRef.current?.abort();
    };
  }, [loadPage]);

  const markCopied = (kind: "loaded" | "full") => {
    setCopied(kind);
    window.setTimeout(() => setCopied((current) => current === kind ? null : current), 1400);
  };

  const copyLoaded = async () => {
    if (content && await copyToClipboard(content)) markCopied("loaded");
  };

  const copyFull = async () => {
    if (recordId == null || !meta.available || !hasScope) {
      setUnavailable(true);
      return;
    }
    copyAbortRef.current?.abort();
    const controller = new AbortController();
    copyAbortRef.current = controller;
    setCopyingFull(true);
    setError(null);
    try {
      if (await copyCompleteToolResult(recordId, botId, userId, controller.signal)) {
        markCopied("full");
      } else {
        setError("Could not copy full output");
      }
    } catch (copyError) {
      if (isAbort(copyError)) return;
      if (copyError instanceof ToolResultUnavailableError) setUnavailable(true);
      else setError(copyError instanceof Error ? copyError.message : "Failed to copy output");
    } finally {
      if (copyAbortRef.current === controller) {
        copyAbortRef.current = null;
        setCopyingFull(false);
      }
    }
  };

  const metadata = [
    formatCount(meta.totalChars, "chars"),
    formatCount(meta.totalTokens, "tokens"),
    meta.complete === false ? "captured before completion" : null,
  ].filter(Boolean).join(" · ");

  return (
    <PopupShell onClose={close} labelledBy="tool-result-inspector-title"
      describedBy="tool-result-inspector-status"
      overlayClassName="bg-black/75"
      panelClassName="floating-glass-surface bg-slate-950/95"
      dataAttribute="tool-result-inspector"
    >
        <header className="flex shrink-0 items-center gap-3 border-b border-white/10 px-3 py-2 sm:px-4">
          <div className="min-w-0 flex-1">
            <h2 id="tool-result-inspector-title" className="truncate text-body font-semibold text-white/90">
              {title} — full output
            </h2>
            <p id="tool-result-inspector-status" className="mt-0.5 text-caption text-white/60" aria-live="polite">
              {unavailable ? "Complete persisted output is unavailable for this result." :
                error ? error :
                loading && !content ? "Loading first page…" :
                metadata || "Persisted output"}
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Close full output" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-white/70 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70">
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="grid shrink-0 grid-cols-2 gap-2 border-b border-white/10 p-2 sm:flex sm:flex-wrap sm:px-4">
          <button type="button" onClick={copyLoaded} disabled={!content} className="inline-flex min-h-8 py-1 items-center justify-center gap-2 rounded-lg border border-white/10 px-3 text-caption text-white/75 hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-40">
            {copied === "loaded" ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />}
            Copy loaded
          </button>
          <button type="button" onClick={copyFull} disabled={copyingFull || unavailable} className="inline-flex min-h-8 py-1 items-center justify-center gap-2 rounded-lg border border-white/10 px-3 text-caption text-white/75 hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-40">
            {copyingFull ? <Loader2 className="h-4 w-4 animate-spin" /> : copied === "full" ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />}
            Copy full
          </button>
          {recordId != null && meta.available && hasScope ? (
            <a href={rawToolResultUrl(recordId, botId, userId)} download={`tool-result-${recordId}.${meta.contentType?.includes("json") ? "json" : "txt"}`} className="inline-flex min-h-8 py-1 items-center justify-center gap-2 rounded-lg border border-white/10 px-3 text-caption text-white/75 hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70">
              <Download className="h-4 w-4" />
              Download raw
            </a>
          ) : (
            <span className="inline-flex min-h-8 py-1 items-center justify-center rounded-lg border border-white/5 px-3 text-caption text-white/30">Download unavailable</span>
          )}
          <button type="button" onClick={() => setWrap((current) => !current)} aria-pressed={wrap} className={`inline-flex min-h-8 py-1 items-center justify-center gap-2 rounded-lg border px-3 text-caption focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 ${wrap ? "border-cyan-300/30 bg-cyan-400/10 text-cyan-100" : "border-white/10 text-white/75 hover:bg-white/[0.07]"}`}>
            <WrapText className="h-4 w-4" />
            Wrap {wrap ? "on" : "off"}
          </button>
        </div>

        <main className="min-h-0 flex-1 overflow-auto bg-black/45 p-3 sm:p-4">
          {unavailable ? (
            <div className="mx-auto mt-10 max-w-lg rounded-xl border border-amber-300/20 bg-amber-400/[0.06] p-4 text-body leading-6 text-amber-100/80">
              This card only has the saved preview. The complete result was not persisted, has expired, or came from an older backend.
            </div>
          ) : error && !content ? (
            <div className="mx-auto mt-10 max-w-lg text-center">
              <p className="text-body text-rose-200/85">{error}</p>
              <button type="button" onClick={(event) => busyClick(event, () => loadPage(0))} className="mt-4 min-h-8 py-1 rounded-lg border border-white/15 px-4 text-body text-white/80 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70">Retry</button>
            </div>
          ) : content ? (
            <pre className={`${MONO} min-w-full text-body leading-6 text-white/80 ${wrap ? "whitespace-pre-wrap break-words [overflow-wrap:anywhere]" : "whitespace-pre"}`}>{shown}</pre>
          ) : (
            <div className="flex h-full items-center justify-center gap-2 text-body text-white/55"><Loader2 className="h-4 w-4 animate-spin" />Loading output…</div>
          )}
        </main>

        {!unavailable && (nextOffset != null || error) && (
          <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-white/10 px-3 py-2 sm:px-4">
            <span className="min-w-0 truncate text-caption text-white/50">{content.length.toLocaleString()} loaded{meta.totalChars != null ? ` of ${meta.totalChars.toLocaleString()} chars` : ""}</span>
            <button type="button" onClick={() => void loadPage(nextOffset ?? content.length)} disabled={loading || nextOffset == null} className="inline-flex min-h-8 py-1 shrink-0 items-center gap-2 rounded-lg border border-cyan-300/25 bg-cyan-400/10 px-4 text-body font-medium text-cyan-100 hover:bg-cyan-400/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-45">
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              {error ? "Retry page" : "Load more"}
            </button>
          </footer>
        )}
    </PopupShell>
  );
}
