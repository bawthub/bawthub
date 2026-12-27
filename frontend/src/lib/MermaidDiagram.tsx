"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { copyToClipboard } from "./clipboard";
import { useBackClosesViewer } from "./navigationGuard";
import { useOverlayEscape } from "./ui/useOverlayEscape";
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
        // Named, not "inherit": mermaid sizes labels in <body>, and text around
        // the finished diagram may use a wider font that would cut them.
        fontFamily: "var(--font-ui)",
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
export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
// A big diagram opens fitted to the screen, but no smaller than this, so its
// labels stay readable.
const OPENING_ZOOM_MIN = 0.5;
// Pointer travel (px) before a press counts as a drag, not a click-to-close.
const DRAG_SLOP = 4;

/**
 * The zoom a diagram opens at: 100%, or less to fit the `room` it has. Rounded
 * down to a whole percent so a fitted diagram never overflows by a fraction.
 */
export function openingZoom(diagram: { w: number; h: number }, room: { w: number; h: number }): number {
  if (!(diagram.w > 0 && diagram.h > 0)) return 1;
  const fit = Math.floor(Math.min(room.w / diagram.w, room.h / diagram.h) * 100) / 100;
  return Math.min(1, Math.max(OPENING_ZOOM_MIN, fit));
}

/**
 * Scroll offset that keeps the point under `client` fixed after the diagram's
 * box moved from `before` to `after` (both viewport rects).
 */
export function anchoredScrollDelta(
  before: { left: number; top: number; width: number; height: number },
  after: { left: number; top: number; width: number; height: number },
  client: { x: number; y: number },
): { dx: number; dy: number } {
  const fx = before.width ? (client.x - before.left) / before.width : 0.5;
  const fy = before.height ? (client.y - before.top) / before.height : 0.5;
  return {
    dx: after.left + fx * after.width - client.x,
    dy: after.top + fy * after.height - client.y,
  };
}

type Anchor = { x: number; y: number; rect: DOMRect };

/**
 * Full-screen overlay for a rendered mermaid diagram. Portal + backdrop-click /
 * Escape to close (mirrors ImageLightbox), with zoom controls since diagrams get
 * dense. Drag (mouse or one finger) pans; pinch or ctrl/⌘+wheel zooms around
 * the pointer; plain wheel scrolls natively.
 */
function MermaidLightbox({ svg, onClose }: { svg: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Mirrors `zoom` for handlers; every setZoom call updates it first.
  const zoomRef = useRef(1);
  // Where the next zoom change should stay put; consumed after re-layout.
  const anchorRef = useRef<Anchor | null>(null);
  const [dragging, setDragging] = useState(false);
  // Natural (zoom=1) SVG dimensions, captured once from the viewBox. We size the
  // SVG's real layout box (width/height) rather than CSS-transforming it, so the
  // scroll container's scrollable area actually grows with zoom — a `transform:
  // scale` only overflows visually and leaves overflow past the start edge
  // unreachable.
  const naturalRef = useRef<{ w: number; h: number } | null>(null);
  // The size Reset returns to; null until the first diagram is measured.
  const openingRef = useRef<number | null>(null);

  // Insert the SVG ourselves, once per diagram: with dangerouslySetInnerHTML
  // any re-render (starting a drag) re-inserted it and wiped the zoom sizing
  // below. Declared before the sizing effect so it runs first.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    // svg is produced by mermaid with securityLevel:"strict" (sanitized).
    surface.innerHTML = svg;
    naturalRef.current = null;
    const el = surface.querySelector("svg");
    const scroller = scrollRef.current;
    if (!el || !scroller) return;
    const vb = el.viewBox?.baseVal;
    const rect = el.getBoundingClientRect();
    const natural = {
      w: vb && vb.width ? vb.width : rect.width,
      h: vb && vb.height ? vb.height : rect.height,
    };
    naturalRef.current = natural;
    // offsetWidth, not clientWidth: a fitted diagram needs no scrollbars.
    const pad = getComputedStyle(scroller);
    const opening = openingZoom(natural, {
      w: scroller.offsetWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight),
      h: scroller.offsetHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom),
    });
    const first = openingRef.current === null;
    openingRef.current = opening;
    // A diagram that changes while open keeps the zoom the user is looking at.
    if (first) {
      zoomRef.current = opening;
      setZoom(opening);
    }
  }, [svg]);

  useLayoutEffect(() => {
    const el = surfaceRef.current?.querySelector("svg");
    if (!el || !naturalRef.current) return;
    const { w, h } = naturalRef.current;
    el.style.maxWidth = "none";
    el.style.width = `${w * zoom}px`;
    el.style.height = `${h * zoom}px`;

    const scroller = scrollRef.current;
    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (!scroller || !anchor) return;
    const { dx, dy } = anchoredScrollDelta(anchor.rect, el.getBoundingClientRect(), anchor);
    scroller.scrollLeft += dx;
    scroller.scrollTop += dy;
  }, [svg, zoom]);

  /** Zoom to `next`, keeping the point at (x, y) (default: view center) fixed. */
  const zoomAt = useCallback((next: number, x?: number, y?: number) => {
    const target = clampZoom(next);
    if (target === zoomRef.current) return;
    const el = surfaceRef.current?.querySelector("svg");
    const scroller = scrollRef.current;
    if (el && scroller) {
      const box = scroller.getBoundingClientRect();
      anchorRef.current = {
        x: x ?? box.left + box.width / 2,
        y: y ?? box.top + box.height / 2,
        rect: el.getBoundingClientRect(),
      };
    }
    zoomRef.current = target;
    setZoom(target);
  }, []);

  /** Back to how it opened: that size, from the diagram's top left. */
  const reset = useCallback(() => {
    anchorRef.current = null;
    const opening = openingRef.current ?? 1;
    zoomRef.current = opening;
    setZoom(opening);
    scrollRef.current?.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "+" || e.key === "=") {
        zoomAt(zoomRef.current + ZOOM_STEP);
      } else if (e.key === "-") {
        zoomAt(zoomRef.current - ZOOM_STEP);
      } else if (e.key === "0") {
        reset();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [zoomAt, reset]);
  useOverlayEscape(true, onClose, { modal: true });
  useBackClosesViewer();

  // Ctrl/⌘+wheel (and trackpad pinch, which arrives as ctrl+wheel) zooms
  // around the pointer. Needs a non-passive listener to stop page zoom.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomAt(zoomRef.current * Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY);
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // Drag to pan (mouse or one finger); two fingers pinch-zoom around their
  // midpoint. Pointer events cover mouse and touch alike; `touch-none` on the
  // surface hands touch gestures to us instead of the browser.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: boolean; pinchDist: number; pinchZoom: number }>({
    moved: false,
    pinchDist: 0,
    pinchZoom: 1,
  });
  const suppressClick = useRef(false);

  const pinchState = () => {
    const [a, b] = [...pointers.current.values()];
    return {
      dist: Math.hypot(a.x - b.x, a.y - b.y),
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      gesture.current.moved = false;
    } else if (pointers.current.size === 2) {
      gesture.current.moved = true;
      gesture.current.pinchDist = pinchState().dist;
      gesture.current.pinchZoom = zoomRef.current;
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const next = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, next);
    const scroller = scrollRef.current;
    if (!scroller) return;
    if (pointers.current.size >= 2) {
      const { dist, mid } = pinchState();
      if (gesture.current.pinchDist > 0) {
        zoomAt(gesture.current.pinchZoom * (dist / gesture.current.pinchDist), mid.x, mid.y);
      }
      return;
    }
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    if (!gesture.current.moved) {
      // Accumulate against the press point until it clears the slop.
      const start = prev;
      if (Math.hypot(dx, dy) < DRAG_SLOP) {
        pointers.current.set(e.pointerId, start);
        return;
      }
      gesture.current.moved = true;
      setDragging(true);
      // Capture only once it is a drag: a captured press retargets its click
      // to the scroller, and a plain click on the diagram must not close.
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    scroller.scrollLeft -= dx;
    scroller.scrollTop -= dy;
  };

  const endPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (pointers.current.size === 1) {
      // Pinch → one finger left: keep panning from where it is now, no jump.
      gesture.current.pinchDist = 0;
    }
    if (pointers.current.size === 0) {
      if (gesture.current.moved) suppressClick.current = true;
      setDragging(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Diagram viewer"
      onClick={onClose}
      className="fixed inset-0 z-popup flex flex-col bg-slate-950/85 backdrop-blur"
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
          onClick={() => zoomAt(zoomRef.current - ZOOM_STEP)}
          aria-label="Zoom out"
          className="h-9 w-9 rounded-full border border-white/15 bg-white/10 text-white flex items-center justify-center hover:bg-white/20 transition"
        >
          <Minus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => zoomAt(zoomRef.current + ZOOM_STEP)}
          aria-label="Zoom in"
          className="h-9 w-9 rounded-full border border-white/15 bg-white/10 text-white flex items-center justify-center hover:bg-white/20 transition"
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={reset}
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

      {/* Scrollable diagram surface. A plain click outside the diagram closes;
          a drag pans (anywhere) and never closes. `m-auto` (not
          justify/items-center) keeps the diagram centered while it fits AND
          scrollable in every direction once it overflows. */}
      <div
        ref={scrollRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onClickCapture={(e) => {
          if (!suppressClick.current) return;
          suppressClick.current = false;
          e.stopPropagation();
        }}
        className={`flex flex-1 touch-none select-none overflow-auto p-4 ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
      >
        <div
          ref={surfaceRef}
          onClick={(e) => e.stopPropagation()}
          // Same typography lock as the inline view (TASK-707): labels were
          // measured at normal weight and tracking.
          className="m-auto [&_svg]:font-normal [&_svg]:tracking-normal"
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
