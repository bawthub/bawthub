import type { CSSProperties } from "react";
import { MOBILE_CHROME_ATTR, MOBILE_CHROME_OFFSET_VAR } from "@/lib/mobileChrome";

/**
 * Repos lists on a phone scroll with the page (TASK-2500), like Tasks: the app
 * scroll container moves, so the section bar rolls up under the app nav
 * (SecondaryNav). A list with its own scroller never moves the section bar.
 *
 * Sticky rows inside such a list stick under the menu, not under the app nav:
 * the list opts in as a chrome "sticky" part, so the menu's slide offset lands
 * on it, and its rows read the resulting top from `--repos-sticky-top`.
 */
export const PAGE_SCROLL_LIST_PROPS = {
  [MOBILE_CHROME_ATTR]: "sticky",
  style: {
    "--repos-sticky-top": `calc(var(--app-nav-height, 56px) + var(--app-secondary-nav-height, 0px) + var(--ops-strip-offset, 0px) + var(--event-row-offset, 0px) - var(${MOBILE_CHROME_OFFSET_VAR}, 0px))`,
  } as CSSProperties,
};

/** A sticky row's top: under the menu in a page-scrolled list, else the list's own top. */
export const STICKY_ROW_TOP = "top-[var(--repos-sticky-top,0px)]";

/**
 * The desktop workspace fills the viewport exactly, so the page itself never
 * scrolls: the app nav, the section bar and PageShell's bottom padding
 * (`flushTop` drops its large-screen top shim).
 */
export const WORKSPACE_HEIGHT =
  "h-[calc(100dvh-var(--app-nav-height,56px)-var(--app-secondary-nav-height,0px)-var(--ops-strip-offset,0px)-var(--event-row-offset,0px)-max(1rem,env(safe-area-inset-bottom)))]";
