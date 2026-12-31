"use client";

/**
 * Fenced ```html-card renderer (TASK-1546).
 *
 * Inert by default (browser-enforced: empty sandbox, no scripts, no network).
 * "Run scripts" is the user's per-card consent and remounts the frame with
 * allow-scripts; "Stop" remounts it inert. At most one card runs at a time;
 * a running card that scrolls away for 1s is stopped. Full screen is a
 * parent-owned portal (not the browser Fullscreen API) and restarts the frame.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Check, Code2, Copy, Maximize2, Play, Square, X } from "lucide-react";
import { HtmlSandboxFrame } from "./HtmlSandboxFrame";
import { HTML_CARD_MAX_BYTES, utf8ByteLength, type CardAppStyles, type CardStyles, type EmojiFont } from "./document";
import { appStylesFor, getAppStyles, getEmojiFont, type AppStyles } from "./appStyles";
import { hasEmoji } from "@/lib/ui/emojiFont";
import { HTML_CARD_OVERLAY_ATTR } from "./overlay";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";
import { copyToClipboard } from "../clipboard";

export type HtmlCardPresentation = "inline" | "compact";
export type HtmlCardReadiness = "ready" | "receiving";

/* ── one running card per tab ─────────────────────────────── */
let runningId: string | null = null;
const listeners = new Set<() => void>();
function setRunning(id: string | null) {
  runningId = id;
  listeners.forEach((fn) => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
const getRunning = () => runningId;

const HEIGHTS: Record<HtmlCardPresentation, { inert: number; min: number; max: number }> = {
  inline: { inert: 320, min: 160, max: 480 },
  compact: { inert: 200, min: 160, max: 240 },
};

const btn =
  "inline-flex min-h-11 sm:min-h-8 items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-label font-medium text-white/80 transition-colors duration-150 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:cursor-not-allowed disabled:opacity-40";

function CopySourceButton({ source }: { source: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={btn}
      onClick={async (event) => {
        event.stopPropagation();
        if (!(await copyToClipboard(source))) return;
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? "Copied" : "Copy source"}
    </button>
  );
}

export interface HtmlCardProps {
  source: string;
  title: string;
  presentation: HtmlCardPresentation;
  readiness: HtmlCardReadiness;
  /** `styles="app"` opts the card into the page's compiled CSS (TASK-1981). */
  styles?: CardStyles;
}

/** The app stylesheet when requested; null while loading, after a failure
 * (the card falls back to the plain theme) or when not requested. */
function useAppStyles(requested: boolean, source: string): { appStyles: CardAppStyles | null; loading: boolean } {
  const [appStyles, setAppStyles] = useState<AppStyles | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!requested || typeof document === "undefined") return;
    let live = true;
    getAppStyles().then(
      (value) => { if (live) setAppStyles(value); },
      (err) => {
        console.warn("html-card: app styles unavailable; using the plain card theme", err);
        if (live) setFailed(true);
      },
    );
    return () => { live = false; };
  }, [requested]);
  const used = useMemo(() => (requested && appStyles ? appStylesFor(appStyles, source) : null), [requested, appStyles, source]);
  if (!requested) return { appStyles: null, loading: false };
  return { appStyles: used, loading: appStyles === null && !failed };
}

/** The site's emoji font for a card that shows emoji; without it the card uses the device's. */
function useEmojiFont(needed: boolean): { emojiFont: EmojiFont | null; loading: boolean } {
  const [emojiFont, setEmojiFont] = useState<EmojiFont | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!needed || typeof document === "undefined") return;
    let live = true;
    getEmojiFont().then(
      (value) => { if (live) setEmojiFont(value); },
      (err) => {
        console.warn("html-card: emoji font unavailable; using the device's emoji", err);
        if (live) setFailed(true);
      },
    );
    return () => { live = false; };
  }, [needed]);
  return { emojiFont: needed ? emojiFont : null, loading: needed && emojiFont === null && !failed };
}

export function HtmlCard({ source, title, presentation, readiness, styles = null }: HtmlCardProps) {
  const { appStyles, loading: stylesLoading } = useAppStyles(styles === "app", source);
  const { emojiFont, loading: emojiLoading } = useEmojiFont(readiness === "ready" && hasEmoji(source));
  const id = useId();
  const holdsSlot = useSyncExternalStore(subscribe, getRunning, () => null) === id;
  // Consent is bound to the exact source that was admitted: any edit or
  // streamed change makes the card inert again (never live-patch running code).
  const [consentSource, setConsentSource] = useState<string | null>(null);
  const running = holdsSlot && consentSource === source;
  const [view, setView] = useState<"card" | "source">("card");
  const [fullscreen, setFullscreen] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const [runtimeError, setRuntimeError] = useState(false);
  const [stoppedNote, setStoppedNote] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const sizes = HEIGHTS[presentation];

  const bytes = utf8ByteLength(source);
  const oversized = bytes > HTML_CARD_MAX_BYTES;
  const canRender = readiness === "ready" && !oversized;

  const stop = useCallback((note: string | null = null) => {
    if (getRunning() === id) setRunning(null);
    setConsentSource(null);
    setHeight(null);
    setRuntimeError(false);
    setStoppedNote(note);
  }, [id]);

  const run = useCallback(() => {
    setHeight(null);
    setRuntimeError(false);
    setStoppedNote(null);
    setView("card");
    setConsentSource(source);
    setRunning(id);
  }, [id, source]);

  // Unmount, or a source change after consent, releases the one-running slot.
  useEffect(() => () => { if (getRunning() === id) setRunning(null); }, [id]);
  useEffect(() => {
    if (holdsSlot && consentSource !== source) setRunning(null);
  }, [holdsSlot, consentSource, source]);

  // A running card in a hidden tab for 1s is stopped, full screen or not.
  useEffect(() => {
    if (!running) return;
    let timer: number | undefined;
    const onVis = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") {
        timer = window.setTimeout(() => {
          setFullscreen(false);
          stop("Stopped while hidden · run again");
        }, 1000);
      }
    };
    onVis();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.clearTimeout(timer);
    };
  }, [running, stop]);

  // A running inline card scrolled offscreen for 1s is stopped. Full screen
  // hides the inline slot by design, so intersection only applies inline.
  useEffect(() => {
    if (!running || fullscreen) return;
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    let timer: number | undefined;
    const io = new IntersectionObserver(([entry]) => {
      window.clearTimeout(timer);
      if (!entry?.isIntersecting) timer = window.setTimeout(() => stop("Stopped while offscreen · run again"), 1000);
    });
    io.observe(el);
    return () => {
      io.disconnect();
      window.clearTimeout(timer);
    };
  }, [running, fullscreen, stop]);

  useEffect(() => {
    if (!fullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prevOverflow; };
  }, [fullscreen]);

  // TASK-3047: the full-screen card joins the overlay stack as a covering
  // overlay, so Escape closes only the topmost overlay and the call follower
  // card knows the composer underneath is covered.
  const fullscreenShown = fullscreen && canRender;
  useEffect(() => (fullscreenShown ? pushOverlayEscape(window, () => setFullscreen(false), { modal: true }) : undefined), [fullscreenShown]);
  useBackClosesViewer(fullscreenShown);

  const mode = running ? "run" : "inert";
  const status = readiness === "receiving"
    ? "Receiving"
    : oversized ? "Cannot run" : running ? "Running" : stoppedNote ? "Stopped" : "Ready";
  const frameHeight = running && height !== null
    ? Math.min(sizes.max, Math.max(sizes.min, height))
    : sizes.inert;

  const runStop = (
    <button
      type="button"
      className={btn}
      disabled={!canRender}
      aria-pressed={running}
      onClick={(event) => { event.stopPropagation(); if (running) stop(); else run(); }}
    >
      {running ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
      {running ? "Stop" : "Run scripts"}
    </button>
  );

  const frame = (fill: boolean) => stylesLoading || emojiLoading ? (
    <div style={fill ? { height: "100%" } : { height: frameHeight }} data-html-card-frame="styles-loading" />
  ) : (
    <HtmlSandboxFrame
      source={source}
      mode={mode}
      appStyles={appStyles}
      emojiFont={emojiFont}
      title={`${title} (${running ? "running" : "scripts off"})`}
      style={fill ? { height: "100%" } : { height: frameHeight }}
      onResize={fill ? undefined : setHeight}
      onRuntimeError={() => setRuntimeError(true)}
    />
  );

  return (
    <div
      ref={rootRef}
      className="my-2 min-w-0 overflow-hidden rounded-xl border border-sky-300/15 bg-slate-950/60"
      data-html-card={status.toLowerCase().replace(/\s+/g, "-")}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="flex flex-col gap-2 border-b border-white/[0.06] px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="min-w-[10rem] flex-1 break-words text-label font-semibold text-white/90">{title}</span>
          <span className="min-w-0 max-w-full truncate text-meta text-white/45" aria-live="polite">
            {status} · Self-contained card{styles === "app" ? " · app styles" : ""}{running ? "" : " · scripts off"}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          {runStop}
          <button
            type="button"
            className={btn}
            disabled={!canRender}
            onClick={(event) => { event.stopPropagation(); setView("card"); setFullscreen(true); }}
          >
            <Maximize2 className="h-3.5 w-3.5" />
            {running ? "Full screen · restarts" : "Full screen"}
          </button>
          <button
            type="button"
            className={btn}
            aria-pressed={view === "source"}
            onClick={(event) => {
              event.stopPropagation();
              if (view === "card") { if (running) stop(); setView("source"); } else setView("card");
            }}
          >
            <Code2 className="h-3.5 w-3.5" />
            {view === "source" ? "Show card" : running ? "Source · stops card" : "Source"}
          </button>
          <CopySourceButton source={source} />
        </div>
      </div>

      {oversized && (
        <div role="alert" className="px-3 py-2 text-label text-amber-200/90">
          Card is {Math.ceil(bytes / 1024)} KB; the limit is {HTML_CARD_MAX_BYTES / 1024} KB. Source and copy are still available.
        </div>
      )}
      {runtimeError && running && (
        <div role="alert" className="px-3 py-2 text-label text-amber-200/90">The card reported a script error.</div>
      )}
      {stoppedNote && !running && view === "card" && (
        <div className="px-3 pt-2 text-meta text-white/45">{stoppedNote}</div>
      )}

      {view === "source" || !canRender ? (
        <pre className="md-pre !my-0 max-h-80 overflow-auto !rounded-none"><code>{source}</code></pre>
      ) : fullscreen ? (
        <div className="px-3 py-6 text-center text-label text-white/45">Open in full screen</div>
      ) : (
        frame(false)
      )}

      {fullscreen && canRender && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 z-popup flex flex-col bg-black/80 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          {...{ [HTML_CARD_OVERLAY_ATTR]: "" }}
          aria-label={title}
          onClick={(event) => { if (event.target === event.currentTarget) setFullscreen(false); }}
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden border border-sky-300/15 bg-slate-950 sm:rounded-xl" style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
            <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] px-3 py-2">
              <span className="min-w-[10rem] flex-1 break-words text-label font-semibold text-white/90">{title}</span>
              <span className="text-meta text-white/45">{running ? "Running" : "Scripts off"}</span>
              {runStop}
              <button type="button" className={btn} onClick={() => setFullscreen(false)} autoFocus>
                <X className="h-3.5 w-3.5" />
                {running ? "Close · restarts" : "Close"}
              </button>
            </div>
            <div className="min-h-0 flex-1">{frame(true)}</div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
