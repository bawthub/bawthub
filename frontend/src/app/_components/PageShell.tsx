"use client";

import { ArrowDown } from "lucide-react";
import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";

interface PageShellProps {
  children: React.ReactNode;
  /** Additional className for the content wrapper (use for top-padding, e.g. "pt-5" or "pt-2") */
  className?: string;
  /** Disable scroll-to-bottom button */
  noScrollButton?: boolean;
  /** Drop horizontal padding + max-width so the content paints edge-to-edge.
   *  Right-panel offset is preserved (that lives on DashboardLayout). Use for
   *  fullscreen grids / walls that want to reach the viewport edges. */
  edgeToEdge?: boolean;
  /** Skip the `lg:pt-3` large-breakpoint shim, so the caller's top padding
   *  holds at every width. For pages that open on a toolbar sitting just
   *  under the nav (the Tasks page toolbar). */
  flushTop?: boolean;
}

/**
 * Shared page-level chrome: standard padding, safe-area insets and a
 * scroll-to-bottom button.
 *
 * Callers must provide base top-padding via `className` (e.g. "pt-5" or "pt-2")
 * since there is no tailwind-merge — the component supplies `lg:pt-3` as the
 * large-breakpoint override.
 */
export default function PageShell({
  children,
  className,
  noScrollButton,
  edgeToEdge = false,
  flushTop = false,
}: PageShellProps) {
  const [showScrollButton, setShowScrollButton] = useState(false);
  const scrollContainerRef = useRef<Element | null>(null);

  useEffect(() => {
    const el = document.querySelector(".app-scroll-container");
    if (!el) return;
    scrollContainerRef.current = el;
    const handler = () => {
      const distanceFromBottom =
        el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowScrollButton(distanceFromBottom > 120);
    };
    el.addEventListener("scroll", handler, { passive: true });
    return () => el.removeEventListener("scroll", handler);
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);

  return (
    <>
      <div
        className={clsx(
          // Horizontal padding (dropped in edge-to-edge for fullscreen walls)
          !edgeToEdge && "px-4 sm:px-6 lg:px-8",
          // Content max-width for consistent feel on wide screens
          edgeToEdge ? "w-full" : "max-w-screen-2xl mx-auto",
          // Vertical padding — edge-to-edge fullscreen walls (e.g. Relay
          // grid) opt out of everything so the child can fill dvh cleanly
          // without a bottom gap or lg:pt-3 shim at the top. The wall handles
          // its own dvh math + docked composer reserve. The app nav sits at
          // the top, so no width reserves bottom-nav space; pages with a
          // docked composer reserve its height themselves.
          !edgeToEdge && !flushTop && "lg:pt-3",
          edgeToEdge ? "pb-0" : "pb-[max(1rem,env(safe-area-inset-bottom))]",
          "transition-[padding] duration-200",
          // Caller overrides (top-padding, min-w-0, etc.) — skipped in
          // edge-to-edge so a caller's `pt-2` doesn't reintroduce a gap.
          !edgeToEdge && className,
        )}
      >
        {children}
      </div>

      {!noScrollButton && showScrollButton && (
        <button
          type="button"
          onClick={scrollToBottom}
          className="fixed bottom-24 right-4 z-30 w-10 h-10 rounded-full bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 flex items-center justify-center text-white/70 hover:text-white transition-all animate-slide-up"
          title="Scroll to bottom"
          data-floats-over-page=""
        >
          <ArrowDown className="w-5 h-5" />
        </button>
      )}
    </>
  );
}
