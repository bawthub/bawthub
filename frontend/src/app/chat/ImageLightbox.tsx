"use client";

import { type TouchEvent as ReactTouchEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, ChevronLeft, ChevronRight, Download, ExternalLink, ZoomOut } from "lucide-react";
import { useImageZoom } from "./useImageZoom";
import type { MessageAttachment } from "./useChatStore";
import { inNativeShell } from "@/lib/nativeShell";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { canDownload, canShareDownloads } from "@/app/nativeShell/downloads";

/** Marks the viewer, which portals to <body>, for hosts that close on an outside press. */
export const IMAGE_LIGHTBOX_SELECTOR = "[data-image-lightbox]";

/**
 * ImageLightbox — full-screen overlay for chat-attached images.
 *
 * Accepts EITHER a single URL (legacy single-image use — the composer
 * preview thumbnail) OR a list of MessageAttachment[] with a starting
 * index (multi-image cycle).  Internally everything is reduced to a
 * normalized list + index so the navigation logic doesn't fork.
 *
 * Behavior:
 *   - Backdrop click / Escape / X button close.
 *   - Left/Right arrow keys + on-screen prev/next cycle when there are
 *     multiple images.  Disabled when there's only one.
 *   - Neighbor `preview` URLs are preloaded on index change so arrow
 *     nav feels instant on the second click.
 *   - "View original" opens the full-size URL when supplied, or the
 *     displayed image otherwise.
 *   - aria role=dialog + aria-modal, focus trap cycling between the
 *     interactive controls only.
 *   - Horizontal swipe on touch screens moves between images (TASK-2494).
 *   - Open/close fade respects `prefers-reduced-motion`.  Component
 *     stays mounted for the fade-out (parent only unmounts after the
 *     `onClose` callback fires post-transition).
 */
/** A generic slide (TASK-2494), e.g. one task image with its caption. */
export interface LightboxSlide {
  src: string;
  original?: string;
  alt: string;
  caption?: string;
}

export interface ImageLightboxProps {
  /** Preferred: multi-image source. */
  attachments?: MessageAttachment[];
  /** Generic multi-image source with captions; used when `attachments` is absent. */
  slides?: LightboxSlide[];
  /** Name of the set being browsed (e.g. "Current result"), shown with the position. */
  label?: string;
  /** Starting index into `attachments` (default 0). */
  index?: number;
  /** Legacy single-image use (composer preview thumbnail). */
  url?: string;
  /** alt text fallback for the legacy single-url shape. */
  alt?: string;
  /** Called after the close transition completes. Parent should unmount on this. */
  onClose: () => void;
}

interface NormalizedSlide {
  /** URL shown first (the 1024px `preview` variant when available). */
  src: string;
  /** The picture as it was sent: takes over from `src` once loaded, and the "view original" link. */
  original?: string;
  alt: string;
  caption?: string;
  width?: number;
  height?: number;
}

const SWIPE_MIN_PX = 50;

/** Follow normal image links and local composer object URLs, not arbitrary schemes. */
function imageLink(url: string): string | undefined {
  if (!url) return undefined;
  try {
    const { protocol } = new URL(url, document.baseURI);
    if (protocol === "https:" || protocol === "http:" || protocol === "blob:") return url;
  } catch {
    // Not a navigable image URL.
  }
}

/** Keys typed into a field or a radio group are theirs, not the viewer's. */
function ownsArrowKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest("input, textarea, select")) return true;
  return target.closest('[role="radiogroup"]') !== null;
}

const CLOSE_TRANSITION_MS = 150;

function usePrefersReducedMotion(): boolean {
  const [prefers, setPrefers] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const frame = requestAnimationFrame(() => setPrefers(mql.matches));
    const handler = (e: MediaQueryListEvent) => setPrefers(e.matches);
    // Older Safari uses addListener; modern browsers use addEventListener.
    if (mql.addEventListener) {
      mql.addEventListener("change", handler);
      return () => { cancelAnimationFrame(frame); mql.removeEventListener("change", handler); };
    }
    mql.addListener(handler);
    return () => { cancelAnimationFrame(frame); mql.removeListener(handler); };
  }, []);
  return prefers;
}

export default function ImageLightbox({
  attachments,
  slides: givenSlides,
  label,
  index = 0,
  url,
  alt,
  onClose,
}: ImageLightboxProps) {
  // Reduce both shapes to a single slide list so the rest of the
  // component doesn't have to branch on which API the caller used.
  const slides = useMemo<NormalizedSlide[]>(() => {
    if (attachments && attachments.length > 0) {
      return attachments.map((a, i) => ({
        src: a.urls.preview ?? a.urls.original,
        original: a.urls.full ?? a.urls.original,
        alt: `Attached image ${i + 1}`,
        width: a.width,
        height: a.height,
      }));
    }
    if (givenSlides && givenSlides.length > 0) return givenSlides;
    if (url) {
      return [{ src: url, alt: alt ?? "Full size" }];
    }
    return [];
  }, [attachments, givenSlides, url, alt]);

  // Clamp the starting index in case the caller passed something stale.
  const initialIndex = slides.length === 0
    ? 0
    : Math.max(0, Math.min(index, slides.length - 1));
  const [selectedIndex, setCurrent] = useState(initialIndex);
  // Derive a valid index immediately if the parent swaps attachments.
  const current = Math.max(0, Math.min(selectedIndex, slides.length - 1));

  // Open/closing transition state.  `mounted` is true the whole life of
  // the component (the parent controls true mount/unmount); `visible`
  // toggles for the fade animation.
  const prefersReducedMotion = usePrefersReducedMotion();
  const [visible, setVisible] = useState(false);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    // Trigger the enter fade on the next frame so the initial render
    // is opacity-0 and the transition has something to interpolate from.
    const frame = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const handleClose = useCallback(() => {
    if (closing) return;
    if (prefersReducedMotion) {
      onClose();
      return;
    }
    setClosing(true);
    setVisible(false);
    window.setTimeout(onClose, CLOSE_TRANSITION_MS);
  }, [closing, onClose, prefersReducedMotion]);

  // TASK-3096: pinch / wheel / double-tap zoom, read on the whole viewer.
  const dialogRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const { zoom, zoomed, reset: resetZoom, consumeDrag } = useImageZoom(dialogRef, frameRef, slides.length > 0);

  const goPrev = useCallback(() => {
    resetZoom();
    setCurrent((c) => {
      const bounded = Math.max(0, Math.min(c, slides.length - 1));
      return bounded <= 0 ? slides.length - 1 : bounded - 1;
    });
  }, [resetZoom, slides.length]);
  const goNext = useCallback(() => {
    resetZoom();
    setCurrent((c) => (c >= slides.length - 1 ? 0 : c + 1));
  }, [resetZoom, slides.length]);

  // Arrows cycle, only when there's more than one slide so we don't intercept
  // arrow keys spuriously. Escape and Back are the overlay hook's, below.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (slides.length > 1 && !ownsArrowKeys(e.target)) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          goPrev();
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          goNext();
        }
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [goPrev, goNext, slides.length]);

  // Preload neighbors so arrow nav is instant after the first click.
  useEffect(() => {
    if (slides.length <= 1) return;
    const prevIdx = current === 0 ? slides.length - 1 : current - 1;
    const nextIdx = current === slides.length - 1 ? 0 : current + 1;
    for (const idx of new Set([prevIdx, nextIdx])) {
      const img = new Image();
      img.src = slides[idx].src;
    }
  }, [current, slides]);

  // Focus management: capture the previously-focused element, focus the
  // dialog on mount, and restore focus on unmount.  Tab trapping cycles
  // through the interactive controls.
  const previouslyFocusedRef = useRef<Element | null>(null);
  useEffect(() => {
    previouslyFocusedRef.current = document.activeElement;
    dialogRef.current?.focus();
    return () => {
      const prev = previouslyFocusedRef.current;
      if (prev instanceof HTMLElement) prev.focus();
    };
  }, []);

  useEffect(() => {
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !dialogRef.current) return;
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button, a[href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => !el.hasAttribute("disabled"));
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", trap);
    return () => window.removeEventListener("keydown", trap);
  }, []);

  useOverlayEscape(true, handleClose);
  useBackClosesViewer();
  const [shell] = useState(inNativeShell);
  /** Slide whose full-size original is shown in place (phone app). */
  const [originalAt, setOriginalAt] = useState<number | null>(null);
  /** Image that didn't load (a non-image file handed to the viewer). */
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  /** Originals already downloaded and decoded, swapped in while zoomed. */
  const [decodedOriginals, setDecodedOriginals] = useState<ReadonlySet<string>>(() => new Set());

  // The preview-size copy shows at once; the original is fetched in the
  // background and swapped in once decoded. It has the same aspect ratio, so
  // the fitted box and the zoom transform stay put. A slide without a known
  // size could grow with the swap, so its original waits until it is zoomed
  // past 1.25x, where the smaller copy blurs.
  const zoomOriginal = slides[current]?.original;
  const wantsOriginal = (zoom.scale > 1.25 || slides[current]?.width !== undefined)
    && Boolean(zoomOriginal) && zoomOriginal !== slides[current]?.src;
  useEffect(() => {
    if (!wantsOriginal || !zoomOriginal || decodedOriginals.has(zoomOriginal)) return;
    let cancelled = false;
    const img = new Image();
    img.src = zoomOriginal;
    img.decode().then(
      () => { if (!cancelled) setDecodedOriginals((prev) => new Set(prev).add(zoomOriginal)); },
      () => { /* Keep the preview if the original can't load. */ },
    );
    return () => { cancelled = true; };
  }, [wantsOriginal, zoomOriginal, decodedOriginals]);

  // Swipe: a mostly-horizontal touch drag past the threshold steps once.
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: ReactTouchEvent) => {
    const t = e.touches[0];
    touchStartRef.current = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchEnd = (e: ReactTouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    // A zoomed image drags to pan; swiping only steps at fit size.
    if (!start || !t || slides.length < 2 || zoomed) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0) goNext(); else goPrev();
  };

  if (slides.length === 0) return null;
  const slide = slides[current];
  const originalLink = imageLink(slide.original ?? slide.src);
  const multi = slides.length > 1;
  // TASK-3096: in the phone app a link to the image would replace the app
  // itself, so "View original" swaps the full-size image in here instead.
  const showingOriginal = originalAt === current && Boolean(slide.original);
  const hasDecodedOriginal = Boolean(slide.original && decodedOriginals.has(slide.original));
  const shownSrc = (showingOriginal || hasDecodedOriginal) && slide.original ? slide.original : slide.src;
  const offerOriginal = Boolean(originalLink) && !(shell && (showingOriginal || !slide.original || slide.original === slide.src));
  const failed = failedSrc === shownSrc;

  const footerControls = (
    <>
      {(multi || label) && (
        <span className="tabular-nums text-white/50" aria-live="polite">
          {label && <span className="mr-1.5 font-medium text-white/70">{label}</span>}
          {multi && <span className="font-mono">{current + 1} / {slides.length}</span>}
        </span>
      )}
      {zoomed && (
        <button
          type="button"
          onClick={resetZoom}
          className="inline-flex min-h-11 items-center gap-1.5 rounded px-2 transition hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60"
        >
          <ZoomOut aria-hidden="true" className="h-3.5 w-3.5" />
          Fit to screen
        </button>
      )}
      {offerOriginal && shell && (
        <button
          type="button"
          onClick={() => { resetZoom(); setOriginalAt(current); }}
          className="inline-flex min-h-11 items-center gap-1.5 rounded px-2 transition hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60"
        >
          View original
        </button>
      )}
      {offerOriginal && !shell && originalLink && (
        <a
          href={originalLink}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1.5 rounded px-2 transition hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60"
        >
          View original
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}
    </>
  );

  // Transition classes — open: scale-100/opacity-100, closed/closing: scale-95/opacity-0.
  // prefers-reduced-motion skips the transform/scale entirely.
  const transitionClass = prefersReducedMotion
    ? `${visible ? "opacity-100" : "opacity-0"} transition-opacity duration-100`
    : `${visible ? "opacity-100 scale-100" : "opacity-0 scale-95"} transition-all duration-150 ease-out`;

  return createPortal(
    <div
      ref={dialogRef}
      data-image-lightbox=""
      role="dialog"
      aria-modal="true"
      aria-label={`Image viewer — ${slide.alt}`}
      tabIndex={-1}
      // A drag (pan or pinch) that ends on the backdrop isn't a tap to close.
      onClick={() => { if (!consumeDrag()) handleClose(); }}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      // touch-action none: pinches zoom the image, never the page behind it.
      style={{ touchAction: "none" }}
      className={`fixed inset-0 z-popup flex flex-col items-center justify-center overflow-hidden bg-slate-950/80 backdrop-blur p-4 outline-none ${transitionClass}`}
    >
      {/* Top-right close button */}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); handleClose(); }}
        aria-label="Close image viewer"
        className="absolute top-4 right-4 h-11 w-11 rounded-full border btn-raised btn-floating flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60 transition touch-target z-10"
      >
        <X className="h-4 w-4" />
      </button>

      {/* Prev / next navigation (only when there are multiple slides) */}
      {multi && (
        <>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); goPrev(); }}
            aria-label="Previous image"
            className="absolute left-2 sm:left-4 top-1/2 -translate-y-1/2 h-12 w-12 rounded-full border btn-raised btn-floating flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60 transition touch-target z-10"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); goNext(); }}
            aria-label="Next image"
            className="absolute right-2 sm:right-4 top-1/2 -translate-y-1/2 h-12 w-12 rounded-full border btn-raised btn-floating flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60 transition touch-target z-10"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </>
      )}

      {/* The image itself.  Stop propagation so backdrop-click-to-close
          doesn't fire when the user just clicks the picture. */}
      {failed ? (
        <div className="flex flex-col items-center gap-3 text-body text-white/70" onClick={(e) => e.stopPropagation()}>
          <p>This file can&apos;t be shown here.</p>
          {canDownload() && (
            <a href={slide.original ?? slide.src} download="" className="inline-flex min-h-11 items-center gap-2 rounded-lg border btn-raised px-4">
              <Download aria-hidden="true" className="h-4 w-4" />
              {canShareDownloads() ? "Save or share" : "Download"}
            </a>
          )}
        </div>
      ) : (
        // The frame keeps the fitted size; only the image inside it scales.
        <div ref={frameRef} className="flex min-h-0 max-w-full justify-center" data-zoom={zoom.scale.toFixed(2)}>
          <img
            key={shownSrc}
            src={shownSrc}
            alt={slide.alt}
            width={slide.width}
            height={slide.height}
            draggable={false}
            onClick={(e) => { e.stopPropagation(); consumeDrag(); }}
            onError={() => setFailedSrc(shownSrc)}
            style={{
              transform: zoomed ? `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` : undefined,
              cursor: zoomed ? "grab" : "zoom-in",
            }}
            className={`min-h-0 max-h-[80dvh] max-w-[90vw] select-none border border-white/10 object-contain shadow-2xl sm:max-h-[85dvh] ${zoomed ? "relative z-[5] rounded-none" : "rounded-xl"}`}
          />
        </div>
      )}

      {/* Footer: counter (multi) + "view original" link.  Click-through to
          the backdrop is intentionally blocked here.  While zoomed the image
          covers it, so the same controls move into a dark pill pinned to the
          bottom; the in-flow footer stays as an invisible spacer so the image
          doesn't jump when zoom starts. */}
      <div
        className={`relative z-10 mt-4 flex items-center gap-4 text-body text-white/70 ${zoomed ? "invisible" : ""}`}
        aria-hidden={zoomed || undefined}
        inert={zoomed || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {footerControls}
      </div>
      {zoomed && (
        <div
          className="fixed left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-white/10 bg-slate-950/75 px-3 text-body text-white/80 shadow-lg backdrop-blur"
          style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 1rem)" }}
          onClick={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          {footerControls}
        </div>
      )}
      {slide.caption && (
        <p className="relative z-10 mt-2 max-w-[min(90vw,42rem)] break-words text-center text-body text-white/80" onClick={(e) => e.stopPropagation()}>
          {slide.caption}
        </p>
      )}
    </div>,
    document.body,
  );
}
