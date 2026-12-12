"use client";

import { type TouchEvent as ReactTouchEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import type { MessageAttachment } from "./useChatStore";
import { inNativeShell } from "../nativeShell/nativeShell";
import { onBackButton } from "../nativeShell/backButton";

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
  /** URL shown in the lightbox (the 1024px `preview` variant when available). */
  src: string;
  /** Optional "view original" link (the 1568px original WebP). */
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
        original: a.urls.original,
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

  const goPrev = useCallback(() => {
    setCurrent((c) => {
      const bounded = Math.max(0, Math.min(c, slides.length - 1));
      return bounded <= 0 ? slides.length - 1 : bounded - 1;
    });
  }, [slides.length]);
  const goNext = useCallback(() => {
    setCurrent((c) => (c >= slides.length - 1 ? 0 : c + 1));
  }, [slides.length]);

  // Keyboard handlers: Esc closes, arrows cycle (only when there's more
  // than one slide so we don't intercept arrow keys spuriously).
  // Capture phase + stopPropagation on Escape: the lightbox is the top layer,
  // so Esc must close ONLY it — not a host dialog (e.g. TaskModal) that also
  // listens for Escape on window.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
        return;
      }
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
  }, [handleClose, goPrev, goNext, slides.length]);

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
  const dialogRef = useRef<HTMLDivElement>(null);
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

  // TASK-3096: the phone's Back closes the viewer rather than leaving the page.
  useEffect(() => onBackButton(handleClose), [handleClose]);
  const [shell] = useState(inNativeShell);
  /** Slide whose full-size original is shown in place (phone app). */
  const [originalAt, setOriginalAt] = useState<number | null>(null);
  /** Image that didn't load (a non-image file handed to the viewer). */
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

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
    if (!start || !t || slides.length < 2) return;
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
  const shownSrc = showingOriginal && slide.original ? slide.original : slide.src;
  const offerOriginal = Boolean(originalLink) && !(shell && (showingOriginal || !slide.original || slide.original === slide.src));
  const failed = failedSrc === shownSrc;

  // Transition classes — open: scale-100/opacity-100, closed/closing: scale-95/opacity-0.
  // prefers-reduced-motion skips the transform/scale entirely.
  const transitionClass = prefersReducedMotion
    ? `${visible ? "opacity-100" : "opacity-0"} transition-opacity duration-100`
    : `${visible ? "opacity-100 scale-100" : "opacity-0 scale-95"} transition-all duration-150 ease-out`;

  // z-[10100]: a lightbox is always opened from whatever surface is on top,
  // so it must sit above every host dialog (TaskModal z-1000, fullscreen tool
  // / diff modals z-9999, ToolResultInspector z-10000).
  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Image viewer — ${slide.alt}`}
      tabIndex={-1}
      onClick={handleClose}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      className={`fixed inset-0 z-[10100] flex flex-col items-center justify-center bg-slate-950/80 backdrop-blur p-4 outline-none ${transitionClass}`}
    >
      {/* Top-right close button */}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); handleClose(); }}
        aria-label="Close image viewer"
        className="absolute top-4 right-4 h-11 w-11 rounded-full border border-white/15 bg-white/10 text-white flex items-center justify-center hover:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60 transition touch-target z-10"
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
            className="absolute left-2 sm:left-4 top-1/2 -translate-y-1/2 h-12 w-12 rounded-full border border-white/15 bg-white/10 text-white flex items-center justify-center hover:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60 transition touch-target z-10"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); goNext(); }}
            aria-label="Next image"
            className="absolute right-2 sm:right-4 top-1/2 -translate-y-1/2 h-12 w-12 rounded-full border border-white/15 bg-white/10 text-white flex items-center justify-center hover:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60 transition touch-target z-10"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </>
      )}

      {/* The image itself.  Stop propagation so backdrop-click-to-close
          doesn't fire when the user just clicks the picture. */}
      {failed ? (
        <p className="text-body text-white/70" onClick={(e) => e.stopPropagation()}>This file can&apos;t be shown here.</p>
      ) : (
        <img
          key={shownSrc}
          src={shownSrc}
          alt={slide.alt}
          width={slide.width}
          height={slide.height}
          onClick={(e) => e.stopPropagation()}
          onError={() => setFailedSrc(shownSrc)}
          className="min-h-0 max-h-[80dvh] max-w-[90vw] rounded-xl border border-white/10 object-contain shadow-2xl sm:max-h-[85dvh]"
        />
      )}

      {/* Footer: counter (multi) + "view original" link.  Click-through to
          the backdrop is intentionally blocked here. */}
      <div
        className="mt-4 flex items-center gap-4 text-body text-white/70"
        onClick={(e) => e.stopPropagation()}
      >
        {(multi || label) && (
          <span className="tabular-nums text-white/50" aria-live="polite">
            {label && <span className="mr-1.5 font-medium text-white/70">{label}</span>}
            {multi && <span className="font-mono">{current + 1} / {slides.length}</span>}
          </span>
        )}
        {offerOriginal && shell && (
          <button
            type="button"
            onClick={() => setOriginalAt(current)}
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
      </div>
      {slide.caption && (
        <p className="mt-2 max-w-[min(90vw,42rem)] break-words text-center text-body text-white/80" onClick={(e) => e.stopPropagation()}>
          {slide.caption}
        </p>
      )}
    </div>,
    document.body,
  );
}
