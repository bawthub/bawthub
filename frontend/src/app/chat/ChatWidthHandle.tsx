"use client";

/**
 * ChatWidthHandle — two thin gradient strips on the left and right edges of
 * the chat content column. Drag either to resize `--chat-content-max-width`.
 *
 * MUST be rendered as the first child inside the content wrapper div (the one
 * with `maxWidth: var(--chat-content-max-width)`) in MessageList.tsx. That
 * div establishes the width boundary these handles sit on.
 *
 * Visual:
 *   - Faint gradient lines (white/cyan) that brighten on hover and glow on drag.
 *   - 8px hit targets (visible line is 2-4px centered within).
 *
 * Interaction:
 *   - Right handle: drag right → wider, drag left → narrower.
 *   - Left handle: drag left → wider, drag right → narrower (symmetric).
 *   - Both update the same CSS var — the column re-centers on every move.
 *   - Double-click either handle resets to default (1152px).
 *   - Writes the CSS variable directly on documentElement — zero React
 *     re-renders of message bubbles during drag.
 *
 * Sticky trick:
 *   The outer container is `position: sticky; top: 0; height: 0`. It sticks
 *   to the top of the scroll viewport but takes zero layout space. Its two
 *   children are absolutely positioned at `left: 0` and `right: 0` of the
 *   content wrapper (the sticky element establishes a containing block like
 *   `position: relative` does), as tall as the transcript pane's own content
 *   box so they cover the full visible area regardless of scroll position.
 *   Never size them from the window: anything taller than the pane adds scroll
 *   room, and a short chat then starts behind the top bar (TASK-3739).
 *   The height is measured here, not taken from `100cqh`: that needs the pane
 *   to be a size container, and then every pane height change (the composer
 *   gaining a line) restyles the whole transcript (TASK-3863).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

const DEFAULT_PX = 1152; // 72rem = max-w-6xl
const MIN_PX = 640; // code blocks become unreadable below this
const ABS_MAX_PX = 5120; // absolute sanity ceiling (5K-ultrawide territory)

// Upper bound for the content lane: the current viewport width, so the lane can
// be dragged all the way to the screen edge (the transcript's symmetric bot-rail
// padding in MessageList still keeps it clear of the fixed rail). A fixed cap
// left dead gutter on ultra-wide monitors — "caps out with huge padding". Falls
// back to the absolute ceiling when window isn't available (SSR/module load).
function maxWidth(): number {
  const vw = typeof window !== "undefined" ? window.innerWidth : ABS_MAX_PX;
  return Math.min(ABS_MAX_PX, Math.max(DEFAULT_PX, vw));
}

function clampWidth(px: number): number {
  return Math.round(Math.min(maxWidth(), Math.max(MIN_PX, px)));
}

function currentWidthVar(): number {
  if (typeof document === "undefined") return DEFAULT_PX;
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue("--chat-content-max-width")
    .trim();
  const px = parseFloat(raw);
  return isNaN(px) ? DEFAULT_PX : px;
}

function applyStoredWidth(): void {
  if (typeof window === "undefined") return;
  const stored = readDevicePreference(DEVICE_PREF_KEYS.chatWidth);
  const px = stored ? clampWidth(parseInt(stored, 10) || DEFAULT_PX) : DEFAULT_PX;
  document.documentElement.style.setProperty("--chat-content-max-width", `${px}px`);
}

function persistWidth(): void {
  const px = currentWidthVar();
  writeDevicePreference(DEVICE_PREF_KEYS.chatWidth, String(clampWidth(px)));
}

function resetWidth(): void {
  document.documentElement.style.setProperty(
    "--chat-content-max-width",
    `${DEFAULT_PX}px`,
  );
  writeDevicePreference(DEVICE_PREF_KEYS.chatWidth, String(DEFAULT_PX));
}

export default function ChatWidthHandle() {
  const [isDragging, setIsDragging] = useState(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(DEFAULT_PX);
  const [dragSign, setDragSign] = useState(1);

  // Apply persisted width on mount
  useEffect(() => {
    applyStoredWidth();
  }, []);

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    const pane = root?.closest(".chat-transcript");
    if (!root || !pane) return;
    const observer = new ResizeObserver(([entry]) => {
      root.style.setProperty("--strip-height", `${entry.contentRect.height}px`);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  // ── Drag machinery ─────────────────────────────────────────────────────
  const beginDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      startXRef.current = e.clientX;
      startWidthRef.current = currentWidthVar();
      setIsDragging(true);
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    },
    [],
  );

  useEffect(() => {
    if (!isDragging) return;

    const onMove = (e: PointerEvent) => {
      const delta = e.clientX - startXRef.current;
      // Column is centered, so ±1px drag ≈ ±2px width (both edges move).
      // Right handle: positive delta = wider. Left handle: negative = wider.
      // The pointerdown handler records the side before this effect runs:
      // right adds delta * 2; left subtracts delta * 2.
      const newWidth = clampWidth(startWidthRef.current + dragSign * delta * 2);
      document.documentElement.style.setProperty(
        "--chat-content-max-width",
        `${newWidth}px`,
      );
    };

    const onUp = () => {
      setIsDragging(false);
      persistWidth();
      document.body.style.removeProperty("user-select");
      document.body.style.removeProperty("cursor");
    };

    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);

    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [isDragging, dragSign]);

  // Store drag direction so the move handler knows which way to scale.
  const onPointerDownLeft = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      setDragSign(-1); // left drag: negative delta = wider
      beginDrag(e);
    },
    [beginDrag],
  );

  const onPointerDownRight = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      setDragSign(1); // right drag: positive delta = wider
      beginDrag(e);
    },
    [beginDrag],
  );

  // ── Shared handle styles ───────────────────────────────────────────────
  const active = isDragging;

  function handleStyle(side: "left" | "right"): React.CSSProperties {
    return {
      position: "absolute",
      top: 0,
      [side]: "-4px", // center the 8px hit target on the wrapper edge
      width: "8px",
      height: "var(--strip-height, 0px)",
      cursor: "col-resize",
      zIndex: 30,
      display: "flex",
      alignItems: "stretch",
      justifyContent: "center",
    } as React.CSSProperties;
  }

  function lineStyle(): React.CSSProperties {
    // Only show the line while actively dragging — no hover feedback, so
    // moving the mouse over toward the bot bar doesn't flash a line.
    const thisActive = active;
    return {
      width: thisActive ? "4px" : "2px",
      height: "100%",
      borderRadius: "2px",
      transition: "width 150ms ease, box-shadow 150ms ease",
      background: thisActive
        ? "linear-gradient(to bottom, rgba(34,211,238,0.55), rgba(59,130,246,0.35), rgba(34,211,238,0.55))"
        : "transparent",
      boxShadow: thisActive ? "0 0 12px rgba(34,211,238,0.25)" : "none",
    };
  }

  return (
    // Sticky zero-height container — stays pinned to top of scroll viewport.
    // Its absolute children are positioned relative to it (sticky establishes
    // a containing block like relative does).
    <div
      ref={rootRef}
      className="hidden md:block"
      style={{
        position: "sticky",
        top: 0,
        height: 0,
        width: "100%",
        zIndex: 20,
        pointerEvents: "none",
      }}
    >
      {/* Left edge handle */}
      <div
        style={{ ...handleStyle("left"), pointerEvents: "auto" }}
        onPointerDown={onPointerDownLeft}
        onDoubleClick={resetWidth}
        title="Drag to resize · Double-click to reset"
        aria-hidden="true"
      >
        <div style={lineStyle()} />
      </div>

      {/* Right edge handle */}
      <div
        style={{ ...handleStyle("right"), pointerEvents: "auto" }}
        onPointerDown={onPointerDownRight}
        onDoubleClick={resetWidth}
        title="Drag to resize · Double-click to reset"
        aria-hidden="true"
      >
        <div style={lineStyle()} />
      </div>
    </div>
  );
}
