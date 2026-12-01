"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "@/lib/routing";
import { useElementHeightVar } from "@/lib/useElementHeightVar";
import { useFoldLadder } from "@/lib/foldLadder";
import {
  MOBILE_CHROME_ATTR,
  MOBILE_CHROME_QUERY,
  mobileChromeClaimed,
  scrollerChromeOffset,
  writeMobileChromeOffset,
} from "@/lib/mobileChrome";
import type { ReactNode } from "react";

export const SECONDARY_NAV_PILL_BASE =
  "tools-subnav-pill inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-label font-medium leading-none transition-all whitespace-nowrap";

export type SecondaryNavTone =
  | "slate"
  | "cyan"
  | "blue"
  | "violet"
  | "amber"
  | "emerald"
  | "pink"
  | "orange"
  | "rose"
  | "teal"
  | "indigo";

/** Top-bar section colours (icon/label), shared with the section dropdowns. */
export const NAV_TONE_COLORS: Record<SecondaryNavTone, { active: string; hover: string; dim: string }> = {
  slate:   { active: "#e2e8f0", hover: "#cbd5e1", dim: "#a4b1c2" },
  cyan:    { active: "#67e8f9", hover: "#22d3ee", dim: "#22d3ee" },
  blue:    { active: "#93c5fd", hover: "#60a5fa", dim: "#60a5fa" },
  violet:  { active: "#c4b5fd", hover: "#a78bfa", dim: "#a78bfa" },
  amber:   { active: "#fcd34d", hover: "#fbbf24", dim: "#fbbf24" },
  emerald: { active: "#6ee7b7", hover: "#34d399", dim: "#34d399" },
  pink:    { active: "#f9a8d4", hover: "#f472b6", dim: "#f472b6" },
  orange:  { active: "#fdba74", hover: "#fb923c", dim: "#fb923c" },
  rose:    { active: "#fda4af", hover: "#fb7185", dim: "#fb7185" },
  teal:    { active: "#5eead4", hover: "#2dd4bf", dim: "#2dd4bf" },
  indigo:  { active: "#a5b4fc", hover: "#818cf8", dim: "#818cf8" },
};

const SECONDARY_NAV_TONE_STYLES: Record<
  SecondaryNavTone,
  {
    active: string;
    inactive: string;
  }
> = {
  slate: {
    active: "[--pill-rgb:148_163_184] border-transparent bg-slate-700/40 text-white",
    inactive: "[--pill-rgb:148_163_184] border-transparent bg-slate-900/60 text-white hover:bg-slate-800/60 hover:text-white",
  },
  cyan: {
    active: "[--pill-rgb:103_232_249] [--pill-deep:var(--color-cyan-900)] border-transparent bg-cyan-900/40 text-cyan-50",
    inactive: "[--pill-rgb:103_232_249] border-transparent bg-slate-900/60 text-white hover:bg-cyan-950/60 hover:text-white",
  },
  blue: {
    active: "[--pill-rgb:147_197_253] [--pill-deep:var(--color-blue-900)] border-transparent bg-blue-900/40 text-blue-50",
    inactive: "[--pill-rgb:147_197_253] border-transparent bg-slate-900/60 text-white hover:bg-blue-950/60 hover:text-white",
  },
  violet: {
    active: "[--pill-rgb:196_181_253] [--pill-deep:var(--color-violet-900)] border-transparent bg-violet-900/40 text-violet-50",
    inactive: "[--pill-rgb:196_181_253] border-transparent bg-slate-900/60 text-white hover:bg-violet-950/60 hover:text-white",
  },
  amber: {
    active: "[--pill-rgb:252_211_77] [--pill-deep:var(--color-amber-900)] border-transparent bg-amber-900/40 text-amber-50",
    inactive: "[--pill-rgb:252_211_77] border-transparent bg-slate-900/60 text-white hover:bg-amber-950/60 hover:text-white",
  },
  emerald: {
    active: "[--pill-rgb:110_231_183] [--pill-deep:var(--color-emerald-900)] border-transparent bg-emerald-900/40 text-emerald-50",
    inactive: "[--pill-rgb:110_231_183] border-transparent bg-slate-900/60 text-white hover:bg-emerald-950/60 hover:text-white",
  },
  pink: {
    active: "[--pill-rgb:249_168_212] [--pill-deep:var(--color-pink-900)] border-transparent bg-pink-900/40 text-pink-50",
    inactive: "[--pill-rgb:249_168_212] border-transparent bg-slate-900/60 text-white hover:bg-pink-950/60 hover:text-white",
  },
  orange: {
    active: "[--pill-rgb:253_186_116] [--pill-deep:var(--color-orange-900)] border-transparent bg-orange-900/40 text-orange-50",
    inactive: "[--pill-rgb:253_186_116] border-transparent bg-slate-900/60 text-white hover:bg-orange-950/60 hover:text-white",
  },
  rose: {
    active: "[--pill-rgb:253_164_175] [--pill-deep:var(--color-rose-900)] border-transparent bg-rose-900/40 text-rose-50",
    inactive: "[--pill-rgb:253_164_175] border-transparent bg-slate-900/60 text-white hover:bg-rose-950/60 hover:text-white",
  },
  teal: {
    active: "[--pill-rgb:94_234_212] [--pill-deep:var(--color-teal-900)] border-transparent bg-teal-900/40 text-teal-50",
    inactive: "[--pill-rgb:94_234_212] border-transparent bg-slate-900/60 text-white hover:bg-teal-950/60 hover:text-white",
  },
  indigo: {
    active: "[--pill-rgb:165_180_252] [--pill-deep:var(--color-indigo-900)] border-transparent bg-indigo-900/40 text-indigo-50",
    inactive: "[--pill-rgb:165_180_252] border-transparent bg-slate-900/60 text-white hover:bg-indigo-950/60 hover:text-white",
  },
};

export function secondaryNavPillClass(
  active: boolean,
  tone: SecondaryNavTone = "slate",
  extraClassName = ""
) {
  const palette = SECONDARY_NAV_TONE_STYLES[tone];
  return [
    SECONDARY_NAV_PILL_BASE,
    active ? palette.active : palette.inactive,
    extraClassName,
  ]
    .filter(Boolean)
    .join(" ");
}

export const SECONDARY_NAV_PORTAL_ID = "secondary-nav-portal";

const SectionBarFoldContext = createContext(0);

/**
 * How far the page header row's controls have folded (TASK-1514, TASK-2168):
 * 0 shows everything spelled out; each step up folds one more thing, in the
 * order the controls define. Only page controls read it: the section's tabs
 * and the page's views never fold.
 */
export function useSectionBarFold(): number {
  return useContext(SectionBarFoldContext);
}

/**
 * The page chrome under the app nav (TASK-2168), at most two rows:
 *
 * 1. The section bar: the section's pages as tabs (`left`), navigation only.
 *    Tabs that don't fit go behind More (SectionTabStrip).
 * 2. The page header row, when the page has views or controls: its views
 *    (`views`, ViewTabs, which scroll and never fold) on the left and its
 *    controls (`right`) on the right.
 *
 * `foldSteps` is how many fold steps the controls offer. The header row folds
 * them one at a time, by its own measured width (lib/foldLadder), until the
 * row fits; past the last step the views scroll inside their own space.
 */
export default function SecondaryNav({
  left,
  views,
  right,
  foldSteps = 0,
  rightLabel,
}: {
  left: ReactNode;
  views?: ReactNode;
  right?: ReactNode;
  foldSteps?: number;
  /** Accessible name for the controls region (e.g. "Board options"). */
  rightLabel?: string;
}) {
  // The portal target lives in the parent <AppMainNav>. On client-side
  // navigations AppMainNav is already committed, so we can resolve it
  // synchronously during render — the portal then mounts in the SAME commit and
  // the useLayoutEffect below measures --app-secondary-nav-height BEFORE paint.
  // That matters: the dashboard layout reserves top space via that variable, so
  // if it stays at its 0px default for even one frame, page content renders
  // *under* this fixed nav (the mobile overlap bug). Only on a cold SPA mount is
  // the target absent (nothing committed yet) — fall back to an rAF poll then.
  // setState in the rAF callback is a platform callback, which the
  // react-hooks/set-state-in-effect rule explicitly allows.
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(() =>
    typeof document === "undefined"
      ? null
      : document.getElementById(SECONDARY_NAV_PORTAL_ID),
  );
  const navRef = useRef<HTMLElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const pathname = usePathname();
  const fold = useFoldLadder(scrollerRef, rowRef, portalTarget ? foldSteps : 0);
  useEffect(() => {
    if (typeof document === "undefined" || portalTarget) return;
    let raf = 0;
    const tick = () => {
      const el = document.getElementById(SECONDARY_NAV_PORTAL_ID);
      if (el) {
        setPortalTarget(el);
      } else {
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [portalTarget]);

  // Page scrolling slides the menu off, 1:1, and back at the top (lib/mobileChrome).
  // Only the route's own scroll container drives it: popovers and nested lists
  // don't, and a surface with its own scroller (the board) claims the offset.
  useEffect(() => {
    if (!portalTarget) return;
    const mobile = window.matchMedia(MOBILE_CHROME_QUERY);
    const write = (scroller: HTMLElement | null) => {
      if (mobileChromeClaimed()) return;
      const limit = navRef.current?.offsetHeight ?? 0;
      const offset = mobile.matches && scroller ? scrollerChromeOffset(scroller, limit) : 0;
      writeMobileChromeOffset(offset, { collapsed: offset >= limit });
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.matches(".app-scroll-container")) write(target);
    };
    // A new route starts from its own position; the next scroll refines it.
    write(null);
    const reset = () => write(null);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    mobile.addEventListener("change", reset);
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      mobile.removeEventListener("change", reset);
      if (!mobileChromeClaimed()) writeMobileChromeOffset(0);
    };
  }, [pathname, portalTarget]);

  // The wrapper keeps its height while the menu slides (it is the layout's top
  // inset) and clips the menu as it passes under the app nav. Its empty band
  // must not catch taps meant for the content scrolling beneath it.
  useElementHeightVar(wrapperRef, "--app-secondary-nav-height", [portalTarget]);

  // One slide element (TASK-1491): the section bar and the page header row
  // slide together. `relative` anchors overlays a control spreads across the
  // bar (the phone search); the header row is not positioned, so it does not
  // clip them.
  const header = views || right;
  const content = (
    <div ref={wrapperRef} className="pointer-events-none overflow-hidden">
      <nav ref={navRef} {...{ [MOBILE_CHROME_ATTR]: "slide" }} className="pointer-events-auto app-top-nav-capsule-glass-dense relative w-full border-b border-cyan-200/20" aria-label="Sub-navigation">
        {/* The tabs take the bar's width and fit themselves to it (SectionTabStrip). */}
        <div className="flex min-h-11 w-full min-w-0 items-center gap-1 px-1.5 py-0.5" data-section-bar>{left}</div>
        {header ? (
          <SectionBarFoldContext.Provider value={fold}>
            {/* Measured at max-content, so the controls fold before the views
                give up any width; past the last step the views scroll. Controls
                that still don't fit the whole row (no views to give way) scroll
                the row sideways instead of being clipped. The scroller is not
                positioned, so it does not clip overlays anchored on the nav. */}
            <div ref={scrollerRef} className="overflow-x-auto touch-pan-x overscroll-x-contain scrollbar-hide border-t border-white/[0.07]" data-page-header-row>
              <div ref={rowRef} className="flex min-h-11 w-full min-w-0 items-center gap-2 px-1.5 py-0.5">
                {views ? <div className="flex min-w-0 shrink items-center">{views}</div> : null}
                {right ? (
                  // Beside views the controls take the right; alone they start
                  // at the left edge, under the tabs, not across a dead gap.
                  <div role="toolbar" aria-label={rightLabel} className={`${views ? "ml-auto " : ""}flex shrink-0 items-center gap-1.5`}>
                    {right}
                  </div>
                ) : null}
              </div>
            </div>
          </SectionBarFoldContext.Provider>
        ) : null}
      </nav>
    </div>
  );

  return portalTarget ? createPortal(content, portalTarget) : null;
}
