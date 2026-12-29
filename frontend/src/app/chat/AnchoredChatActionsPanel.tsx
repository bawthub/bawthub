"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { readVisibleViewport } from "@/lib/ui/visibleViewport";

type MenuPosition = { left: number; bottom: number; width: number; maxHeight: number };
type Viewport = { left: number; top: number; width: number; height: number; layoutHeight: number };

const INSET = 12;
const GAP = 8;
/** The single-column (drill-in) menu. */
const CHAT_MENU_WIDTH = 320;
/** One column of the wide menu; wide layouts place whole columns side by side. */
export const CHAT_MENU_COLUMN_WIDTH = 296;
/** Below this usable height the menu keeps its drill-in submenus (TASK-2597). */
export const CHAT_MENU_INLINE_MIN_HEIGHT = 420;

/**
 * TASK-2659: the wide menu is one fixed width, centered on the composer.
 * TASK-4621: roomy enough that a wide system font doesn't squeeze the left column.
 */
export const CHAT_MENU_WIDE_WIDTH = 600;

/**
 * Clamp the popover to the visible viewport, even when the composer is in a
 * narrow split pane. When `composer` is given the menu centers on it and sits
 * above its top edge at every width (a two-row phone composer puts the trigger
 * below the input row); the drill-in menu then matches the composer's width up
 * to the wide width. Without it the menu stays right-aligned to its trigger.
 */
export function chatActionsMenuPosition(
  trigger: Pick<DOMRect, "left" | "right" | "top">,
  viewport: Viewport,
  columns = 1,
  composer?: Pick<DOMRect, "left" | "right"> & Partial<Pick<DOMRect, "top">> | null,
): MenuPosition {
  const fit = Math.max(0, viewport.width - 2 * INSET);
  const width = composer
    ? Math.min(CHAT_MENU_WIDE_WIDTH, columns > 1 ? CHAT_MENU_WIDE_WIDTH : Math.max(CHAT_MENU_WIDTH, composer.right - composer.left), fit)
    : Math.min(columns > 1 ? CHAT_MENU_WIDE_WIDTH : CHAT_MENU_WIDTH, fit);
  const want = composer ? (composer.left + composer.right - width) / 2 : trigger.right - width;
  const left = Math.max(viewport.left + INSET,
    Math.min(want, viewport.left + viewport.width - width - INSET));
  const top = Math.min(trigger.top, composer?.top ?? trigger.top);
  return {
    left,
    bottom: Math.max(INSET, viewport.layoutHeight - top + GAP),
    width,
    maxHeight: Math.max(0, top - viewport.top - GAP - INSET),
  };
}

/** The wide menu needs this many columns; with fewer it keeps the drill-in. */
export const CHAT_MENU_MIN_INLINE_COLUMNS = 3;

/**
 * TASK-2597: how many columns fit. One column keeps today's drill-in menu;
 * three or more show everything inline. Decided by the visible viewport, not
 * the device, so a narrow or short desktop window keeps the drill-in.
 */
export function chatActionsMenuColumns(
  trigger: Pick<DOMRect, "top">,
  viewport: Viewport,
  maxColumns = 3,
): number {
  if (trigger.top - viewport.top - GAP - INSET < CHAT_MENU_INLINE_MIN_HEIGHT) return 1;
  const fit = Math.min(maxColumns, Math.floor((viewport.width - 2 * INSET) / CHAT_MENU_COLUMN_WIDTH));
  return fit >= CHAT_MENU_MIN_INLINE_COLUMNS ? fit : 1;
}

const FOCUSABLE = "button, input, select, textarea, a[href], [tabindex]:not([tabindex='-1'])";

/** Enough of a focused control to find its counterpart after the menu changes layout. */
export type MenuFocus = { tag: string; name: string; section: string | null };

export function describeMenuFocus(el: Element): MenuFocus {
  // Menu switches are named by their <label for>, not their own text.
  const label = (el as HTMLButtonElement).labels?.[0]?.textContent?.trim();
  const name = el.getAttribute("aria-label") ?? (label || null) ?? el.getAttribute("title") ?? el.textContent?.trim() ?? "";
  const section = el.closest("[data-menu-section-block]")?.getAttribute("data-menu-section-block")
    ?? el.closest("[data-menu-section]")?.getAttribute("data-menu-section") ?? null;
  return { tag: el.tagName, name, section };
}

/**
 * TASK-2597: when inline ↔ drill-in swaps the menu's content, focus the same
 * control if it is still shown, else its section (entry row or block), else
 * the menu's trigger, so keyboard focus never drops to the page.
 */
export function restoreMenuFocus(panel: Element, focus: MenuFocus, trigger: HTMLElement | null) {
  const usable = (el: HTMLElement) => !el.matches(":disabled, [aria-disabled='true']") && !el.closest("[hidden], [inert]");
  const all = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(usable);
  const block = focus.section ? panel.querySelector(`[data-menu-section-block="${focus.section}"]`) : null;
  const targets = [
    ...(focus.name ? all.filter((el) => el.tagName === focus.tag && describeMenuFocus(el).name === focus.name) : []),
    // A section's switcher button carries the attribute itself (rail) or sits in an element that does (ViewTabs row).
    ...(focus.section ? all.filter((el) => el.closest("[data-menu-section]")?.getAttribute("data-menu-section") === focus.section) : []),
    ...(block ? all.filter((el) => block.contains(el)) : []),
    trigger,
  ];
  // Try in order until focus actually lands; an element can still refuse it.
  for (const el of targets) {
    el?.focus({ preventScroll: true });
    if (el && document.activeElement === el) return;
  }
}

const MenuLayoutHold = createContext<((on: boolean) => void) | null>(null);

/**
 * Keep the menu's column count while `active` (e.g. a nested editor dialog is
 * open): the wide and drill-in layouts own different instances of a control,
 * so swapping them would unmount the editor and lose its draft. Only position
 * follows the viewport until it is released. A no-op outside the menu.
 */
export function useHoldMenuLayout(active: boolean) {
  const hold = useContext(MenuLayoutHold);
  useEffect(() => {
    if (!active || !hold) return;
    hold(true);
    return () => hold(false);
  }, [active, hold]);
}

/** `children` may take the column count to lay its content out to fit. */
/** TASK-3060: the quick tile menu opens right at its trigger, sized to its content. */
export function quickMenuPosition(
  trigger: Pick<DOMRect, "left" | "top">,
  viewport: Pick<Viewport, "left" | "top" | "width" | "layoutHeight">,
): Omit<MenuPosition, "width"> & { width: number | undefined } {
  return {
    left: Math.max(viewport.left + INSET, Math.min(trigger.left, viewport.left + viewport.width - QUICK_MENU_WIDTH - INSET)),
    bottom: Math.max(INSET, viewport.layoutHeight - trigger.top + GAP),
    width: undefined,
    maxHeight: Math.max(0, trigger.top - viewport.top - GAP - INSET),
  };
}
const QUICK_MENU_WIDTH = 296;

export default function AnchoredChatActionsPanel({ triggerRef, children, maxColumns = 1, quick = false }: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  children: ReactNode | ((columns: number) => ReactNode);
  maxColumns?: number;
  quick?: boolean;
}) {
  const [layout, setLayout] = useState<{ position: MenuPosition; columns: number } | null>(null);
  const holds = useRef(0);
  const heldColumns = useRef<number | null>(null);
  const shownColumns = useRef<number | null>(null);
  const updateRef = useRef<() => void>(() => {});
  const hold = useCallback((on: boolean) => {
    holds.current += on ? 1 : -1;
    if (on && holds.current === 1) heldColumns.current = shownColumns.current;
    if (!on && holds.current === 0) {
      heldColumns.current = null;
      updateRef.current();
    }
  }, []);
  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const vp = window.visualViewport;
    const visible = readVisibleViewport();
    const rect = trigger.getBoundingClientRect();
    const viewport = {
      left: vp?.offsetLeft ?? 0,
      top: visible?.offsetTop ?? 0,
      width: vp?.width ?? window.innerWidth,
      height: visible?.height ?? window.innerHeight,
      layoutHeight: window.innerHeight,
    };
    if (quick) {
      shownColumns.current = 1;
      setLayout({ position: quickMenuPosition(rect, viewport) as MenuPosition, columns: 1 });
      return;
    }
    const fit = maxColumns > 1 ? chatActionsMenuColumns(rect, viewport, maxColumns) : 1;
    const columns = heldColumns.current ?? fit;
    shownColumns.current = columns;
    const column = trigger.closest("[data-composer-column]")?.getBoundingClientRect() ?? null;
    setLayout({ position: chatActionsMenuPosition(rect, viewport, columns, column), columns });
  }, [triggerRef, maxColumns, quick]);
  useLayoutEffect(() => { updateRef.current = updatePosition; }, [updatePosition]);

  useLayoutEffect(() => {
    updatePosition();
    const vp = window.visualViewport;
    const observer = new ResizeObserver(updatePosition);
    if (triggerRef.current) observer.observe(triggerRef.current);
    // The position also follows the composer (a growing draft moves its top).
    const composer = triggerRef.current?.closest("[data-composer-column]");
    if (composer) observer.observe(composer);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    vp?.addEventListener("resize", updatePosition);
    vp?.addEventListener("scroll", updatePosition);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      vp?.removeEventListener("resize", updatePosition);
      vp?.removeEventListener("scroll", updatePosition);
    };
  }, [triggerRef, updatePosition]);

  // The last control focused inside the menu; cleared when focus moves elsewhere.
  const panelRef = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<MenuFocus | null>(null);
  const inline = (layout?.columns ?? 1) > 1;
  const shownInline = useRef(inline);
  useLayoutEffect(() => {
    if (shownInline.current === inline) return;
    shownInline.current = inline;
    const panel = panelRef.current;
    const active = document.activeElement;
    if (!panel || !lastFocus.current || (active && active !== document.body && active.isConnected)) return;
    restoreMenuFocus(panel, lastFocus.current, triggerRef.current);
  }, [inline, triggerRef]);

  if (!layout) return null;
  return createPortal(
    <MenuLayoutHold.Provider value={hold}>
    <div
      ref={panelRef}
      onFocus={(e) => { lastFocus.current = describeMenuFocus(e.target); }}
      onBlur={(e) => {
        // A control removed by a layout change blurs with no next target; keep it then.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) lastFocus.current = null;
      }}
      data-composer-actions-panel
      data-menu-columns={layout.columns}
      className="chat-settings-popover fixed z-popup rounded-xl border border-cyan-200/15 shadow-xl overflow-x-hidden overflow-y-auto overscroll-contain"
      // Inline pickers scroll inside their column, sized from the menu's room.
      style={{ ...layout.position, "--chat-menu-h": `${layout.position.maxHeight}px` } as CSSProperties}
    >
      {typeof children === "function" ? children(layout.columns) : children}
    </div>
    </MenuLayoutHold.Provider>,
    document.body,
  );
}
