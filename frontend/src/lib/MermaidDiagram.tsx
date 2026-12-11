"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { copyToClipboard } from "./clipboard";
import { Copy, Check, Code2, Maximize2, X, Plus, Minus, RotateCcw } from "lucide-react";

// Mermaid is heavy (~1MB+). Load it lazily, once, on first diagram render so it
// stays out of the main chat bundle. `startOnLoad:false` — we drive render()
// ourselves; `securityLevel:"strict"` sanitizes label HTML.
type MermaidModule = typeof import("mermaid")["default"];
let mermaidPromise: Promise<MermaidModule> | null = null;

function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        theme: "dark",
        securityLevel: "strict",
        fontFamily: "inherit",
      });
      return mermaid;
    });
  }
  return mermaidPromise;
}

// Monotonic id suffix so concurrent diagrams never collide on the temp DOM node
// mermaid creates during render.
let renderSeq = 0;

const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;
const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

/**
 * Full-screen overlay for a rendered mermaid diagram. Portal + backdrop-click /
 * Escape to close (mirrors ImageLightbox), with zoom controls since diagrams get
 * dense. Pan is native scroll on the overflow container.
 */
function MermaidLightbox({ svg, onClose }: { svg: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const surfaceRef = useRef<HTMLDivElement>(null);
  // Natural (zoom=1) SVG dimensions, captured once from the viewBox. We size the
  // SVG's real layout box (width/height) rather than CSS-transforming it, so the
  // scroll container's scrollable area actually grows with zoom — a `transform:
  // scale` only overflows visually and leaves overflow past the start edge
  // unreachable.
  const naturalRef = useRef<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const el = surfaceRef.current?.querySelector("svg");
    if (!el) return;
    if (!naturalRef.current) {
      const vb = el.viewBox?.baseVal;
      const rect = el.getBoundingClientRect();
      naturalRef.current = {
        w: vb && vb.width ? vb.width : rect.width,
        h: vb && vb.height ? vb.height : rect.height,
      };
    }
    const { w, h } = naturalRef.current;
    el.style.maxWidth = "none";
    el.style.width = `${w * zoom}px`;
    el.style.height = `${h * zoom}px`;
  }, [svg, zoom]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "+" || e.key === "=") {
        setZoom((z) => clampZoom(z + ZOOM_STEP));
      } else if (e.key === "-") {
        setZoom((z) => clampZoom(z - ZOOM_STEP));
      } else if (e.key === "0") {
        setZoom(1);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Diagram viewer"
      onClick={onClose}
      className="fixed inset-0 z-[200] flex flex-col bg-slate-950/85 backdrop-blur"
    >
      {/* Toolbar */}
      <div
        className="flex items-center justify-end gap-1 p-3"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="mr-2 font-mono text-caption tabular-nums text-white/50">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
          aria-label="Zoom out"
          className="h-9 w-9 rounded-full border border-white/15 bg-white/10 text-white flex items-center justify-center hover:bg-white/20 transition"
        >
          <Minus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
          aria-label="Zoom in"
          className="h-9 w-9 rounded-full border border-white/15 bg-white/10 text-white flex items-center justify-center hover:bg-white/20 transition"
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setZoom(1)}
          aria-label="Reset zoom"
          className="h-9 w-9 rounded-full border border-white/15 bg-white/10 text-white flex items-center justify-center hover:bg-white/20 transition"
        >
          <RotateCcw className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close diagram viewer"
          className="ml-2 h-11 w-11 rounded-full border border-white/15 bg-white/10 text-white flex items-center justify-center hover:bg-white/20 transition"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable diagram surface. Click-through closes; the diagram itself
          swallows the click so panning/selection doesn't dismiss the modal.
          `m-auto` (not justify/items-center) keeps the diagram centered while
          it fits AND scrollable in every direction once it overflows. */}
      <div className="flex-1 overflow-auto p-4 flex">
        <div
          ref={surfaceRef}
          onClick={(e) => e.stopPropagation()}
          className="m-auto"
          // svg is produced by mermaid with securityLevel:"strict" (sanitized).
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </div>
    </div>,
    document.body,
  );
}

interface Props {
  code: string;
}

/**
 * Renders a ```mermaid fenced block as an SVG diagram. While the block is still
 * streaming (incomplete/invalid), mermaid.parse throws and we keep showing the
 * last good SVG (or a raw-source fallback) instead of flashing an error.
 */
export default function MermaidDiagram({ code }: Props) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, "");

  useEffect(() => {
    let cancelled = false;
    const source = code.trim();
    if (!source) {
      // Clear the previous diagram after commit; a new source may arrive first
      // while a streamed message is still being updated.
      queueMicrotask(() => {
        if (cancelled) return;
        setSvg(null);
        setError(null);
        setFullscreen(false);
      });
      return () => { cancelled = true; };
    }
    (async () => {
      try {
        const mermaid = await loadMermaid();
        // Validate first so a mid-stream partial diagram doesn't throw from
        // render() and leave orphan DOM behind.
        await mermaid.parse(source);
        const { svg: out } = await mermaid.render(`mermaid-${rawId}-${renderSeq++}`, source);
        if (!cancelled) {
          setSvg(out);
          setError(null);
        }
      } catch (e) {
        // Keep any previously rendered SVG; only surface an error if we have
        // nothing valid to show (i.e. the diagram never parsed).
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, rawId]);

  const copySource = useCallback(async () => {
    if (!(await copyToClipboard(code))) {
      console.error("Copy failed");
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [code]);

  // Nothing rendered yet and no error → still loading/streaming.
  if (!svg && !error) {
    return (
      <div className="my-2 rounded-lg border border-white/10 bg-slate-900/50 px-3 py-2 text-caption text-white/40">
        Rendering diagram…
      </div>
    );
  }

  // Never parsed → show the raw source so content is never lost.
  if (!svg && error) {
    return (
      <div className="relative group my-2">
        <pre className="md-pre">
          <code className="language-mermaid">{code}</code>
        </pre>
        <button
          onClick={copySource}
          className="absolute top-1.5 right-1.5 p-1 rounded-md bg-white/5 hover:bg-white/15 text-white/30 hover:text-white/80 transition-all opacity-0 group-hover:opacity-100 hover-reveal"
          aria-label="Copy diagram source"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
      </div>
    );
  }

  return (
    <div className="relative group my-2 rounded-lg border border-white/10 bg-slate-900/40 p-3">
      <div className="absolute top-1.5 right-1.5 z-10 flex gap-1 opacity-0 group-hover:opacity-100 transition-all hover-reveal">
        <button
          onClick={() => setFullscreen(true)}
          className="p-1 rounded-md bg-white/5 hover:bg-white/15 text-white/30 hover:text-white/80 transition-all"
          aria-label="View diagram fullscreen"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={() => setShowSource((s) => !s)}
          className="p-1 rounded-md bg-white/5 hover:bg-white/15 text-white/30 hover:text-white/80 transition-all"
          aria-label={showSource ? "Show diagram" : "Show source"}
        >
          <Code2 className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={copySource}
          className="p-1 rounded-md bg-white/5 hover:bg-white/15 text-white/30 hover:text-white/80 transition-all"
          aria-label="Copy diagram source"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
      </div>
      {showSource ? (
        <pre className="md-pre !my-0">
          <code className="language-mermaid">{code}</code>
        </pre>
      ) : (
        <div
          className="mermaid-diagram overflow-x-auto [&_svg]:mx-auto [&_svg]:block [&_svg]:h-auto [&_svg]:max-w-full [&_svg]:font-normal [&_svg]:tracking-normal"
          // svg is produced by mermaid with securityLevel:"strict" (sanitized).
          dangerouslySetInnerHTML={{ __html: svg as string }}
        />
      )}
      {fullscreen && svg && (
        <MermaidLightbox svg={svg} onClose={() => setFullscreen(false)} />
      )}
    </div>
  );
}
