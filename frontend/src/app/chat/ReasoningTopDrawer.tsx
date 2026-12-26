"use client";

import React from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import type { BotColorPalette } from "@/lib/botColorUtils";
import { usePreference } from "@/lib/preferences";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { ReasoningBody } from "./reasoning/ReasoningBody";
import { REASONING_BODY_BASE_CLASS } from "./reasoning/reasoningBodyStyle";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import type { TurnActivity } from "./reasoning/turnActivity";
import { CloudStatusLabel, CloudTurnActions, useCloudTurnStatus } from "./status/CloudTurnStatus";
import type { LiveUpstreamStatus } from "./status/liveUpstreamStatus";
import { compactReasoningPreview } from "./reasoning/reasoningPreview";
import { useReasoningTailFollow } from "./reasoning/useReasoningTailFollow";
import {
  DEFAULT_TOP_DRAWER_MAX_HEIGHT_VH,
  TOP_DRAWER_MAX_HEIGHT_KEY,
  MAX_TOP_DRAWER_MAX_HEIGHT_VH,
  MIN_TOP_DRAWER_MAX_HEIGHT_VH,
  normalizeTopDrawerMaxHeightVh,
  resizeTopDrawerMaxHeightVh,
  stepTopDrawerMaxHeightVh,
} from "./reasoning/topDrawerHeight";
import {
  calculateCollapsedDrawerWidth,
  calculateDrawerInsets,
  calculateDrawerTop,
  reasoningDrawerAvailableWidth,
  resolveDrawerWidth,
  type DrawerInsets,
  type ElementBounds,
} from "./reasoning/topDrawerWidth";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

const REASONING_DOCK_EXPANDED_KEY = ACCOUNT_PREF_KEYS.reasoningDockExpanded;
const REASONING_DOCK_MAX_HEIGHT_KEY = TOP_DRAWER_MAX_HEIGHT_KEY;

interface ResizeState {
  pointerId: number;
  startPointerY: number;
  startHeightVh: number;
  viewportHeight: number;
}

type TintedStyle = React.CSSProperties & {
  "--floating-reasoning-tint": string;
  "--floating-reasoning-accent": string;
};

/**
 * Live reasoning drawer anchored to the top of the chat pane. Touch layouts
 * portal it to the viewport for safe-area handling; desktop keeps it pane-local
 * so split chats each retain their own bounds.
 */
/** Buttons a split pane floats over its top corners (Unpin, Autopilot, pane switches). */
const PANE_CORNER_CONTROL_SELECTOR = "[data-pane-corner-control]";
/** A split layout's pane container; its corner controls are its direct children. */
const SPLIT_PANE_SELECTOR = "[data-chat-pane], [data-workspace-pane]";

export default function ReasoningTopDrawer({
  title,
  botAvatar,
  botAvatarRender,
  reasoning,
  activity,
  phase,
  onStopTurn,
  onResumeTurn,
  live,
  visible,
  palette,
  portalToViewport,
  onReadingChange,
}: {
  title: string;
  botAvatar?: string | null;
  botAvatarRender?: string | null;
  reasoning: string;
  activity: TurnActivity;
  phase: LiveUpstreamStatus | null;
  onStopTurn?: (turnId: string) => void | Promise<void>;
  onResumeTurn?: (turnId: string, userMessageId: string, instruction?: string) => void | Promise<void>;
  live: boolean;
  visible: boolean;
  palette: BotColorPalette;
  portalToViewport: boolean;
  onReadingChange: (reading: boolean) => void;
}) {
  const [open, setOpen] = usePreference<boolean>(REASONING_DOCK_EXPANDED_KEY, true);
  const bubbleSize = useChatBubbleSizeClasses();
  const status = useCloudTurnStatus(activity, live, phase);
  const [savedMaxHeightVh, setSavedMaxHeightVh] = usePreference<number>(
    REASONING_DOCK_MAX_HEIGHT_KEY,
    DEFAULT_TOP_DRAWER_MAX_HEIGHT_VH,
  );
  const maxHeightVh = normalizeTopDrawerMaxHeightVh(savedMaxHeightVh);
  const [liveMaxHeightVh, setLiveMaxHeightVh] = React.useState<number | null>(null);
  const [resizing, setResizing] = React.useState(false);
  const [collapsedWidth, setCollapsedWidth] = React.useState<number | null>(null);
  const [insets, setInsets] = React.useState<DrawerInsets>({ left: 8, right: 8 });
  const [top, setTop] = React.useState(0);
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  const surfaceRef = React.useRef<HTMLDivElement | null>(null);
  const resizeRef = React.useRef<ResizeState | null>(null);
  const liveMaxHeightRef = React.useRef<number | null>(null);
  const availableWidthRef = React.useRef<HTMLDivElement | null>(null);
  const measureRef = React.useRef<HTMLDivElement | null>(null);
  const {
    scrollRef: bodyRef,
    contentRef,
    onScroll,
  } = useReasoningTailFollow(open && live, reasoning);
  const preview = compactReasoningPreview(reasoning);
  const previewLines = (phase && live
    ? [status.label, status.duration].filter(Boolean).join(" · ")
    : preview || status.label).split("\n").filter(Boolean);

  React.useEffect(() => () => onReadingChange(false), [onReadingChange]);

  React.useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const rectBounds = (element: Element | null): ElementBounds | null => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    };
    // Corner controls belong to the split pane that owns this drawer. The
    // viewport-portaled (phone) drawer is not inside a pane, so it has none.
    const ownPane = portalToViewport ? null : host.closest(SPLIT_PANE_SELECTOR);
    const ownControls = () => ownPane
      ? Array.from(ownPane.querySelectorAll(PANE_CORNER_CONTROL_SELECTOR))
      : [];
    const updateGeometry = () => {
      const pane = rectBounds(host.parentElement);
      if (!pane) return;
      const paneControls = ownControls()
        .map((control) => rectBounds(control))
        .filter((bounds): bounds is ElementBounds => bounds != null);
      const nextInsets = calculateDrawerInsets(
        pane,
        rectBounds(document.querySelector("[data-app-bot-rail]")),
        paneControls,
      );
      const nextTop = calculateDrawerTop(
        pane,
        rectBounds(document.querySelector("[data-app-primary-nav]")),
      );
      setInsets((current) => current.left === nextInsets.left && current.right === nextInsets.right ? current : nextInsets);
      if (!portalToViewport) setTop((current) => current === nextTop ? current : nextTop);
    };

    updateGeometry();
    const observer = new ResizeObserver(updateGeometry);
    if (host.parentElement) observer.observe(host.parentElement);
    const rightControl = document.querySelector("[data-app-bot-rail]");
    const nav = document.querySelector("[data-app-primary-nav]");
    if (rightControl) observer.observe(rightControl);
    if (nav) observer.observe(nav);
    // Pinning or unpinning mounts/unmounts a corner control without resizing
    // the pane, so watch the pane's own children and each control's size.
    let observedControls: Element[] = [];
    const observeControls = () => {
      for (const control of observedControls) observer.unobserve(control);
      observedControls = ownControls();
      for (const control of observedControls) observer.observe(control);
    };
    observeControls();
    const controlMutations = ownPane
      ? new MutationObserver(() => {
          observeControls();
          updateGeometry();
        })
      : null;
    if (ownPane) controlMutations?.observe(ownPane, { childList: true });
    window.addEventListener("resize", updateGeometry);
    return () => {
      observer.disconnect();
      controlMutations?.disconnect();
      window.removeEventListener("resize", updateGeometry);
    };
  }, [portalToViewport]);

  React.useLayoutEffect(() => {
    const available = availableWidthRef.current;
    const measure = measureRef.current;
    // Collapsed width is only read when closed; measuring while open forces a
    // layout of the live body every frame (TASK-2052).
    if (open || !available || !measure) return;

    const updateWidth = () => {
      const widestLine = Array.from(measure.children).reduce(
        (width, child) => Math.max(width, (child as HTMLElement).scrollWidth),
        0,
      );
      const nextWidth = calculateCollapsedDrawerWidth(
        reasoningDrawerAvailableWidth(available.clientWidth),
        widestLine,
      );
      if (!nextWidth) return;
      setCollapsedWidth((current) => current === nextWidth ? current : nextWidth);
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(available);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [open, preview, status.label, status.duration]);

  const beginResize = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((event) => {
    if ((event.pointerType === "mouse" && event.button !== 0) || resizeRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    onReadingChange(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeRef.current = {
      pointerId: event.pointerId,
      startPointerY: event.clientY,
      startHeightVh: maxHeightVh,
      viewportHeight: window.innerHeight,
    };
    liveMaxHeightRef.current = maxHeightVh;
    setLiveMaxHeightVh(maxHeightVh);
    setResizing(true);
  }, [maxHeightVh, onReadingChange]);

  const moveResize = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((event) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    const nextHeightVh = resizeTopDrawerMaxHeightVh(
      resize.startHeightVh,
      event.clientY - resize.startPointerY,
      resize.viewportHeight,
    );
    liveMaxHeightRef.current = nextHeightVh;
    setLiveMaxHeightVh(nextHeightVh);
  }, []);

  const endResize = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((event) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    resizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setResizing(false);
    const committedHeightVh = liveMaxHeightRef.current;
    liveMaxHeightRef.current = null;
    if (committedHeightVh != null) setSavedMaxHeightVh(committedHeightVh);
    setLiveMaxHeightVh(null);
    const surface = surfaceRef.current;
    const rect = surface?.getBoundingClientRect();
    const pointerInside = rect &&
      event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!pointerInside) onReadingChange(false);
  }, [onReadingChange, setSavedMaxHeightVh]);

  const onResizeKeyDown = React.useCallback<React.KeyboardEventHandler<HTMLDivElement>>((event) => {
    const direction = event.key === "ArrowDown"
      ? "increase"
      : event.key === "ArrowUp"
        ? "decrease"
        : null;
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    setSavedMaxHeightVh(stepTopDrawerMaxHeightVh(maxHeightVh, direction));
  }, [maxHeightVh, setSavedMaxHeightVh]);

  const effectiveMaxHeightVh = liveMaxHeightVh ?? maxHeightVh;
  const style: TintedStyle = {
    "--floating-reasoning-tint": palette.hex,
    "--floating-reasoning-accent": palette.textColor,
  };
  const drawer = (
    <div
      ref={hostRef}
      className={`pointer-events-none ${portalToViewport ? "fixed" : "absolute"} inset-x-0 z-40 transition-opacity duration-200 ease-out motion-reduce:transition-none ${visible ? "opacity-100" : "opacity-0"}`}
      style={{
        top: portalToViewport
          ? "calc(var(--app-content-top-inset, var(--app-nav-height, 56px)) - 0.25rem + var(--event-row-offset, 0px) + var(--chat-strip-offset, 0px))"
          : `calc(${top}px + var(--event-row-offset, 0px) + var(--chat-strip-offset, 0px))`,
        paddingLeft: `calc(env(safe-area-inset-left, 0px) + ${insets.left}px)`,
        paddingRight: `calc(env(safe-area-inset-right, 0px) + ${insets.right}px)`,
      }}
      aria-hidden={!visible}
    >
      <div ref={availableWidthRef} className="relative mx-auto" style={{ maxWidth: "var(--chat-content-max-width, 72rem)" }}>
        <div
          ref={measureRef}
          aria-hidden="true"
          className="pointer-events-none absolute invisible whitespace-nowrap text-body"
        >
          {previewLines.map((line, index) => <span key={`${index}:${line}`} className="block w-max">{line}</span>)}
        </div>
        <div
          ref={surfaceRef}
          className="floating-glass-surface floating-reasoning-window pointer-events-auto relative mx-auto min-w-0 overflow-hidden rounded-xl border"
          onPointerEnter={() => onReadingChange(true)}
          onPointerLeave={() => {
            if (!resizeRef.current) onReadingChange(false);
          }}
          onFocusCapture={() => onReadingChange(true)}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) onReadingChange(false);
          }}
          style={{
            ...style,
            width: open ? "fit-content" : resolveDrawerWidth(collapsedWidth),
            minWidth: "min(100%, 280px)",
            maxWidth: open ? "min(100%, 48rem)" : "100%",
          }}
        >
          <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-label={`${open ? "Collapse" : "Expand"} ${title} activity: ${status.label}`}
            className="touch-hit flex min-h-8 min-w-0 flex-1 items-center gap-2 px-3 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70"
          >
            <BotAvatar
              avatar={botAvatar}
              avatarRender={botAvatarRender}
              palette={palette}
              size="sm"
              variant="rail"
            />
            <span className="min-w-0 flex-1 text-body text-white/90">
              {open ? (
                <span className={`block truncate text-white/90 ${bubbleSize.reasoningHeader}`}>{title} · <CloudStatusLabel {...status} /></span>
              ) : (
                <span className="line-clamp-3 whitespace-pre-line break-words text-white/90">
                  {phase && live ? <CloudStatusLabel {...status} /> : preview || <CloudStatusLabel {...status} />}
                </span>
              )}
            </span>
            <ChevronDown
              aria-hidden="true"
              className={`ml-1 h-4 w-4 shrink-0 text-white/45 transition-transform duration-200 ease-out motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
            />
          </button>
          {!portalToViewport && (
            <CloudTurnActions phase={phase} onStop={onStopTurn} onResume={onResumeTurn} layout="inline" className="pr-2" />
          )}
          </div>
          {portalToViewport && (
            // Touch: actions get their own line, indented to the title text
            // (px-3 + w-5 avatar + gap-2) so they read as part of the header.
            <CloudTurnActions phase={phase} onStop={onStopTurn} onResume={onResumeTurn} layout="row" className="pb-2 pl-10 pr-3" />
          )}
          {open && reasoning.trim() && (
            <div
              ref={bodyRef}
              onScroll={onScroll}
              role="region"
              aria-label="Live reasoning"
              style={{
                // One line + py-2/pb-4 + border; never let the 44px handle overlap the header.
                // Resolve lh with the same local text metrics as the reasoning, not global defaults.
                minHeight: "max(2.75rem, calc(1lh + 1.5rem + 1px))",
                maxHeight: `min(${effectiveMaxHeightVh}vh, calc(100dvh - var(--app-content-top-inset, var(--app-nav-height, 56px)) - 2rem))`,
              }}
              className={`select-text overflow-y-auto border-t border-white/10 bg-black/[0.04] px-3 py-2 pb-4 shadow-inner shadow-black/10 scrollbar-hide ${bubbleSize.reasoningBody}`}
            >
              <div ref={contentRef}>
                <ReasoningBody reasoning={reasoning} streaming={live} className={`${REASONING_BODY_BASE_CLASS} ${bubbleSize.reasoningBody}`} />
              </div>
            </div>
          )}
          {open && !!reasoning.trim() && (
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="horizontal"
              aria-valuemin={MIN_TOP_DRAWER_MAX_HEIGHT_VH}
              aria-valuemax={MAX_TOP_DRAWER_MAX_HEIGHT_VH}
              aria-valuenow={effectiveMaxHeightVh}
              aria-valuetext={`${effectiveMaxHeightVh}% of viewport height`}
              aria-label="Resize docked reasoning maximum height"
              title="Drag to change maximum height · Arrow keys adjust"
              className={`group/resize absolute bottom-0 left-1/2 z-20 flex h-11 w-24 -translate-x-1/2 touch-none cursor-ns-resize items-end justify-center pb-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-200/70 ${resizing ? "bg-white/[0.03]" : ""}`}
              onPointerDown={beginResize}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onKeyDown={onResizeKeyDown}
            >
              <span className="pointer-events-none h-1 w-12 rounded-full bg-white/15 transition-colors group-hover/resize:bg-white/35 group-focus-visible/resize:bg-cyan-200/55 motion-reduce:transition-none" />
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return portalToViewport ? createPortal(drawer, document.body) : drawer;
}
