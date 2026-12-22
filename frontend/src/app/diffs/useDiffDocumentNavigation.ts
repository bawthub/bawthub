"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { nearestSurvivingId } from "./document";

/**
 * Reading-position controller for the continuous diff document.
 *
 * - Active section = last section whose top has passed the sticky chrome, or
 *   the final section once the document is scrolled to its end.
 *   Computed at most once per animation frame; React state only changes when
 *   the active id changes (no per-pixel renders).
 * - Anchor = { section id, offset from its sticky-aligned top }. Whenever the
 *   document resizes (lazy bodies loading, context expansion, live refresh),
 *   the anchor is re-applied so the reader never jumps. `overflow-anchor: none`
 *   on the scroll root keeps the browser from adjusting a second time.
 * - Jumps are explicit: they align the target under the sticky chrome, keep
 *   re-aligning while the target (and anything above it) measures, and stop as
 *   soon as the reader scrolls themselves. Jumps never touch browser history;
 *   callers decide whether an explicit selection deserves a URL change.
 * - Removed anchors fall back to `nearestSurvivingId` (next, else previous).
 */

type Anchor = { id: string; offset: number };

/** Session-only reading positions for close/reopen restoration, by scope key. */
const savedAnchors = new Map<string, Anchor>();

const JUMP_SETTLE_MS = 4000;

export type DiffDocumentNavigation = {
  activeId: string | null;
  /** Section most recently targeted by an explicit jump (mount + load first). */
  jumpTargetId: string | null;
  registerSection: (id: string, element: HTMLElement | null) => void;
  jumpTo: (id: string, options?: { focus?: boolean }) => void;
  jumpRelative: (direction: -1 | 1) => void;
};

export function useDiffDocumentNavigation({
  scrollRef,
  contentRef,
  stickyRef,
  ids,
  initialId,
  restoreKey,
  onActiveChange,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  stickyRef: RefObject<HTMLElement | null>;
  ids: readonly string[];
  initialId?: string | null;
  restoreKey?: string | null;
  onActiveChange?: (id: string) => void;
}): DiffDocumentNavigation {
  const sections = useRef(new Map<string, HTMLElement>());
  const idsRef = useRef(ids);
  const anchorRef = useRef<Anchor | null>(null);
  const pendingJumpRef = useRef<{ id: string; offset: number; until: number } | null>(null);
  const initialActive = initialId ?? ids[0] ?? null;
  const activeRef = useRef<string | null>(initialActive);
  const onActiveChangeRef = useRef(onActiveChange);
  const [activeId, setActiveIdState] = useState<string | null>(initialActive);
  const [jumpTargetId, setJumpTargetId] = useState<string | null>(initialId ?? null);

  useEffect(() => { onActiveChangeRef.current = onActiveChange; }, [onActiveChange]);

  const setActive = useCallback((id: string | null) => {
    if (!id || activeRef.current === id) return;
    activeRef.current = id;
    setActiveIdState(id);
    onActiveChangeRef.current?.(id);
  }, []);

  // Account for the sticky bar's height and any top offset so jumps land
  // directly below the chrome, whether it is flush or inset.
  const stickyOffset = useCallback(() => {
    const el = stickyRef.current;
    if (!el) return 0;
    return el.offsetHeight + (parseFloat(getComputedStyle(el).top) || 0);
  }, [stickyRef]);

  /** Scroll position at which `element` sits directly under the sticky chrome. */
  const alignedTop = useCallback((element: HTMLElement) => {
    const root = scrollRef.current!;
    return element.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - stickyOffset();
  }, [scrollRef, stickyOffset]);

  const computeActive = useCallback((): string | null => {
    const root = scrollRef.current;
    const order = idsRef.current;
    if (!root || order.length === 0) return null;
    // No scroll-past-end space, so short trailing files can never reach the
    // sticky chrome; at the bottom the last file is the one being read.
    if (root.scrollTop > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - 1) {
      return order[order.length - 1] ?? null;
    }
    // Binary search: sections are laid out in document order.
    let low = 0;
    let high = order.length - 1;
    let found = 0;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const element = sections.current.get(order[mid]);
      if (!element) { high = mid - 1; continue; }
      if (alignedTop(element) <= root.scrollTop + 1) {
        found = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return order[found] ?? null;
  }, [alignedTop, scrollRef]);

  const recordAnchor = useCallback(() => {
    const root = scrollRef.current;
    const id = computeActive();
    const element = id ? sections.current.get(id) : null;
    if (!root || !id || !element) return;
    anchorRef.current = { id, offset: root.scrollTop - alignedTop(element) };
    if (!pendingJumpRef.current) setActive(id);
  }, [alignedTop, computeActive, scrollRef, setActive]);

  const alignTo = useCallback((id: string, offset: number) => {
    const root = scrollRef.current;
    const element = sections.current.get(id);
    if (!root || !element) return;
    const next = Math.max(0, alignedTop(element) + offset);
    if (Math.abs(root.scrollTop - next) > 0.5) root.scrollTop = next;
  }, [alignedTop, scrollRef]);

  const jumpTo = useCallback((id: string, options: { focus?: boolean } = {}) => {
    if (!sections.current.has(id)) return;
    pendingJumpRef.current = { id, offset: 0, until: Date.now() + JUMP_SETTLE_MS };
    anchorRef.current = { id, offset: 0 };
    setJumpTargetId(id);
    setActive(id);
    alignTo(id, 0);
    if (options.focus !== false) {
      const heading = sections.current.get(id)?.querySelector<HTMLElement>("[data-diff-section-heading]");
      heading?.focus({ preventScroll: true });
    }
  }, [alignTo, setActive]);

  const jumpRelative = useCallback((direction: -1 | 1) => {
    const order = idsRef.current;
    const index = activeRef.current ? order.indexOf(activeRef.current) : -1;
    const next = order[index + direction];
    if (next) jumpTo(next);
  }, [jumpTo]);

  const registerSection = useCallback((id: string, element: HTMLElement | null) => {
    if (element) sections.current.set(id, element);
    else if (sections.current.get(id)) sections.current.delete(id);
  }, []);

  // Passive scroll → anchor + active id, once per frame. User input ends jumps.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const pending = pendingJumpRef.current;
        if (pending && Date.now() > pending.until) pendingJumpRef.current = null;
        recordAnchor();
      });
    };
    const endJump = () => {
      if (!pendingJumpRef.current) return;
      pendingJumpRef.current = null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) endJump();
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    root.addEventListener("wheel", endJump, { passive: true });
    root.addEventListener("touchstart", endJump, { passive: true });
    root.addEventListener("pointerdown", endJump, { passive: true });
    root.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", onScroll);
      root.removeEventListener("wheel", endJump);
      root.removeEventListener("touchstart", endJump);
      root.removeEventListener("pointerdown", endJump);
      root.removeEventListener("keydown", onKey);
    };
  }, [recordAnchor, scrollRef]);

  // Any size change: keep the reader where they were (or finish a jump).
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      const pending = pendingJumpRef.current;
      if (pending && Date.now() <= pending.until) {
        alignTo(pending.id, pending.offset);
        return;
      }
      pendingJumpRef.current = null;
      const anchor = anchorRef.current;
      if (anchor) alignTo(anchor.id, anchor.offset);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [alignTo, contentRef]);

  // Document membership changes (refresh, ignore, commit): re-home the anchor.
  useLayoutEffect(() => {
    const previous = idsRef.current;
    idsRef.current = ids;
    if (previous === ids) return;
    const survivors = new Set(ids);
    const anchor = anchorRef.current;
    if (anchor && !survivors.has(anchor.id)) {
      const nearest = nearestSurvivingId(previous, survivors, anchor.id);
      anchorRef.current = nearest ? { id: nearest, offset: 0 } : null;
      if (nearest) alignTo(nearest, 0);
      // Nothing from before is left (another repo was picked): start at the top.
      else if (scrollRef.current) scrollRef.current.scrollTop = 0;
    }
    const pending = pendingJumpRef.current;
    if (pending && !survivors.has(pending.id)) pendingJumpRef.current = null;
    if (activeRef.current && !survivors.has(activeRef.current)) {
      const nearest = nearestSurvivingId(previous, survivors, activeRef.current) ?? ids[0] ?? null;
      activeRef.current = null;
      setActive(nearest);
    } else if (!activeRef.current && ids[0]) {
      setActive(ids[0]);
    }
  }, [alignTo, ids, scrollRef, setActive]);

  // Initial landing: explicit file first, else the saved position for this scope.
  const landedRef = useRef(false);
  useLayoutEffect(() => {
    if (landedRef.current) return;
    landedRef.current = true;
    if (initialId && sections.current.has(initialId)) {
      jumpTo(initialId, { focus: true });
      return;
    }
    const saved = restoreKey ? savedAnchors.get(restoreKey) : undefined;
    if (saved) {
      const target = nearestSurvivingId([saved.id], new Set(idsRef.current), saved.id);
      if (target) {
        pendingJumpRef.current = { id: target, offset: saved.offset, until: Date.now() + JUMP_SETTLE_MS };
        anchorRef.current = { id: target, offset: saved.offset };
        setJumpTargetId(target);
        setActive(target);
        alignTo(target, saved.offset);
      }
    }
  }, [alignTo, initialId, jumpTo, restoreKey, setActive]);

  useEffect(() => () => {
    if (restoreKey && anchorRef.current) savedAnchors.set(restoreKey, anchorRef.current);
  }, [restoreKey]);

  return { activeId, jumpTargetId, registerSection, jumpTo, jumpRelative };
}
