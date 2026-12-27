"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "@/lib/AppLink";
import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import { hrefQueryMatches } from "@/lib/navigation/trackedRepoRows";
import { useLongPress } from "@/app/(app)/longPress";
import { pillLinkFor, sectionPillClick, submenuTabStep } from "./navSectionGesture";
import { closestActivePage } from "@/lib/navigation/main";
import type { ResolvedMainMenuItem } from "@/lib/navigation/types";
import { mouseCameHere } from "@/lib/ui/mouseCameHere";
import { openModalOverlays } from "@/lib/ui/overlayStack";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { flushAnchor, navPanelSize, headingStyle, NAV_PANEL_FLOATING_CLASS, NAV_PANEL_FLUSH_CLASS, NavPanelLink, NavPanelTabs, tint, toneOf, type NavPanelTab } from "./navPanel";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";

/** Desktop panels fit their content within these bounds; long labels ellipsize. */
const VIEWPORT_GUTTER = 8;
const OPEN_DELAY_MS = 120;
const CLOSE_DELAY_MS = 220;
/** Hover grace for moving diagonally from a page row into its flyout. */
const SUBMENU_CLOSE_DELAY_MS = 320;
const FLYOUT_GAP = 4;

/** One row of a page's submenu (Chat › Conversation › a bot). */
export type NavSubmenuEntry = { key: string; label: string; href: string; icon: ReactNode; current: boolean; onSelect?: () => void };
export type NavSubmenu = { label: string; entries: NavSubmenuEntry[] };

/** One menu open at a time across the bar. */
let closeOther: (() => void) | null = null;


/** What the arrow keys step through: links, and a custom panel's marked buttons. */
function menuItems(panel: HTMLElement | null): HTMLElement[] {
  return Array.from(panel?.querySelectorAll<HTMLElement>("a[href], button[data-menu-item]:not([disabled])") ?? []);
}

/**
 * Hover dropdown for a top-bar section that has pages (TASK-2178/2174).
 * The section pill stays an ordinary link to the section's shortcut
 * (`shortcutHref`, set in Settings > Navigation; TASK-2319) and keeps its look:
 * - mouse: hovering opens the pages panel; clicking the pill goes to the shortcut;
 * - touch/pen: a tap opens the panel (a second tap closes it); press and hold
 *   goes to the shortcut (the release after the hold is dropped);
 * - keyboard/screen reader: the pill is a link to the shortcut; a separate
 *   disclosure button right after it (invisible until focused) opens the panel.
 */
export default function NavSectionMenu({
  item,
  renderLink,
  submenuFor,
  panelFor,
  fill = false,
}: {
  /** A section that draws its own panel body (Chat's modes, TASK-3485); null keeps the page list. */
  panelFor?: (item: ResolvedMainMenuItem, close: () => void) => ReactNode | null;
  item: ResolvedMainMenuItem;
  /** Fill the parent's width (a phone top-bar slot). */
  fill?: boolean;
  /** A page with a submenu gets a chevron: a flyout for mouse/keyboard, a drill-in list for touch. */
  submenuFor?: (page: ResolvedMainMenuItem) => NavSubmenu | null;
  /** Render the section pill (a link); `open` lets it show its hover state. */
  renderLink: (open: boolean) => ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const search = useSearchParams().toString();
  const [open, setOpen] = useState(false);
  const [openPathname, setOpenPathname] = useState(pathname);
  if (openPathname !== pathname) {
    setOpenPathname(pathname);
    if (open) setOpen(false);
  }
  const [position, setPosition] = useState<{ top: number; left: number; width: number | undefined; maxHeight: number; tab: NavPanelTab } | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | null>(null);
  const focusOnOpen = useRef(false);
  const panelId = useId();
  const flyoutRef = useRef<HTMLDivElement>(null);
  const subTimer = useRef<number | null>(null);
  // The page whose submenu is showing, and how: beside the panel, or in place of its list.
  const [sub, setSub] = useState<{ pageId: string; mode: "flyout" | "drill" } | null>(null);
  const focusSubOnOpen = useRef(false);
  if (!open && sub) setSub(null);
  const openRef = useRef(open);
  useEffect(() => { openRef.current = open; }, [open]);
  const pages = item.children.flatMap((child): ResolvedMainMenuItem[] => child.kind === "LINK" ? [child] : child.children);

  const clearTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const clearSubTimer = () => {
    if (subTimer.current !== null) window.clearTimeout(subTimer.current);
    subTimer.current = null;
  };
  const hideNow = useCallback(() => {
    clearTimer();
    if (subTimer.current !== null) window.clearTimeout(subTimer.current);
    subTimer.current = null;
    setOpen(false);
  }, []);
  const show = useCallback(() => {
    clearTimer();
    if (closeOther && closeOther !== hideNow) closeOther();
    closeOther = hideNow;
    setOpen(true);
  }, [hideNow]);
  // Touch/pen: a tap toggles the panel; press and hold goes to the shortcut
  // at 400 ms, and the click the browser sends after the hold is dropped.
  const goToShortcut = useCallback(() => {
    hideNow();
    router.push(item.shortcutHref);
  }, [hideNow, router, item.shortcutHref]);
  const hold = useLongPress(goToShortcut, { delayMs: 400 });
  // The pointer that produced the coming click; null for keyboard activation.
  const pointerType = useRef<string | null>(null);
  const onLinkPointerDown = useCallback((event: ReactPointerEvent<HTMLSpanElement>) => {
    if (!pillLinkFor(anchorRef.current, event.target)) return;
    pointerType.current = event.pointerType;
    hold.down(event);
  }, [hold]);
  const onLinkClickCapture = useCallback((event: ReactMouseEvent<HTMLSpanElement>) => {
    if (!pillLinkFor(anchorRef.current, event.target)) return;
    // A keyboard click has detail 0; only a pointer click carries its pointer type.
    const action = sectionPillClick({ pointerType: event.detail === 0 ? null : pointerType.current, holdFired: hold.consumeClick() });
    pointerType.current = null;
    if (action === "follow") return;
    event.preventDefault();
    event.stopPropagation();
    if (action === "toggle") {
      if (openRef.current) hideNow(); else show();
    }
  }, [hold, hideNow, show]);
  const scheduleClose = () => {
    clearTimer();
    timer.current = window.setTimeout(() => {
      // Keyboard focus inside the panel or on the button keeps it open.
      const active = document.activeElement;
      if (active && (panelRef.current?.contains(active) || flyoutRef.current?.contains(active) || buttonRef.current === active)) return;
      setOpen(false);
    }, CLOSE_DELAY_MS);
  };
  const scheduleOpen = () => {
    clearTimer();
    // Switching straight from another open section menu is instant.
    // A click on the pill can open a dialog (unsaved changes) before this fires;
    // both share one layer, so a menu opening now would cover it.
    timer.current = window.setTimeout(() => { if (openModalOverlays() === 0) show(); }, closeOther && closeOther !== hideNow ? 0 : OPEN_DELAY_MS);
  };

  useEffect(() => () => {
    clearTimer();
    clearSubTimer();
    if (closeOther === hideNow) closeOther = null;
  }, [hideNow]);

  const place = useCallback(() => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Every width fits its content, phones included; clamp into the viewport.
    const width = undefined;
    // Apply the content sizing before measuring, so a panel left open across a
    // resize is measured at its content width.
    const panel = panelRef.current;
    const floor = anchorRef.current?.querySelector("a")?.getBoundingClientRect().width ?? 0;
    if (panel && width === undefined) Object.assign(panel.style, navPanelSize(floor));
    const shown = width ?? panel?.getBoundingClientRect().width ?? floor;
    const left = Math.min(Math.max(VIEWPORT_GUTTER, rect.left), window.innerWidth - shown - VIEWPORT_GUTTER);
    // The panel hangs flush off the bar's bottom edge, under a tab from the pill.
    const { top, tab } = flushAnchor(anchorRef.current?.querySelector("a") ?? anchorRef.current!);
    setPosition({
      top,
      left,
      width,
      maxHeight: Math.max(0, window.innerHeight - top - VIEWPORT_GUTTER),
      tab,
    });
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open || !position || !focusOnOpen.current) return;
    focusOnOpen.current = false;
    const items = menuItems(panelRef.current);
    (items.find((el) => el.matches("[aria-current='page'], [aria-pressed='true']")) ?? items[0])?.focus();
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: Node) =>
      Boolean(panelRef.current?.contains(target) || flyoutRef.current?.contains(target) || anchorRef.current?.contains(target));
    const onDown = (event: PointerEvent) => { if (!inside(event.target as Node)) hideNow(); };
    const onFocusIn = (event: FocusEvent) => { if (!inside(event.target as Node)) hideNow(); };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [open, place, hideNow]);
  useOverlayEscape(open, () => { hideNow(); buttonRef.current?.focus(); });

  // The panels are portaled to body, so Tab order out of them is restored by hand:
  // backwards returns to the disclosure button; forwards continues after it.
  const tabOutOfMenu = (backwards: boolean) => {
    const button = buttonRef.current;
    hideNow();
    if (backwards || !button) { button?.focus(); return; }
    const focusable = Array.from(document.querySelectorAll<HTMLElement>(
      "a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex='-1'])",
    )).filter((el) => !panelRef.current?.contains(el) && !flyoutRef.current?.contains(el) && el.getClientRects().length > 0);
    const after = focusable.find((el) => button.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    (after ?? button).focus();
  };

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const links = menuItems(panelRef.current);
    const index = links.indexOf(document.activeElement as HTMLElement);
    // The panel is portaled to body, so Tab order is restored by hand: Shift+Tab off the
    // first row returns to the disclosure button; Tab off the last row continues after it.
    if (event.key === "Tab" && (event.shiftKey ? index <= 0 : index === links.length - 1)) {
      event.preventDefault();
      tabOutOfMenu(event.shiftKey);
      return;
    }
    // Home and End move the caret in a panel's search box.
    if (event.target instanceof HTMLInputElement && (event.key === "Home" || event.key === "End")) return;
    if (event.key === "ArrowRight" && index >= 0) {
      const pageId = links[index]?.closest<HTMLElement>("[data-submenu-page]")?.dataset.submenuPage;
      if (pageId) {
        event.preventDefault();
        openSub(pageId, "flyout", true);
        return;
      }
    }
    const next = event.key === "ArrowDown" ? index + 1
      : event.key === "ArrowUp" ? index - 1
        : event.key === "Home" ? 0
          : event.key === "End" ? links.length - 1
            : null;
    if (next === null || links.length === 0) return;
    event.preventDefault();
    links[(next + links.length) % links.length]?.focus();
  };

  const openSub = (pageId: string, mode: "flyout" | "drill", focus: boolean) => {
    clearSubTimer();
    clearTimer();
    focusSubOnOpen.current = focus;
    setSub({ pageId, mode });
  };
  const scheduleSubClose = () => {
    clearSubTimer();
    subTimer.current = window.setTimeout(() => {
      const active = document.activeElement;
      if (active && flyoutRef.current?.contains(active)) return;
      setSub((current) => (current?.mode === "flyout" ? null : current));
    }, SUBMENU_CLOSE_DELAY_MS);
  };
  const closeSubTo = (pageId: string) => {
    clearSubTimer();
    setSub(null);
    // Back out to the page row the submenu came from.
    window.requestAnimationFrame(() => {
      panelRef.current?.querySelector<HTMLAnchorElement>(`[data-submenu-page="${CSS.escape(pageId)}"] a[href]`)?.focus();
    });
  };
  const allPages = item.children.flatMap((child): ResolvedMainMenuItem[] => child.kind === "LINK" ? [child] : child.children);
  const subPage = sub ? allPages.find((page) => page.id === sub.pageId) ?? null : null;
  const submenu = subPage ? submenuFor?.(subPage) ?? null : null;
  const flyout = sub?.mode === "flyout" && submenu ? submenu : null;
  const drill = sub?.mode === "drill" && submenu ? submenu : null;
  useOverlayEscape(open && !!submenu, () => { if (sub) closeSubTo(sub.pageId); });

  // Place the flyout beside its row (flipping left when it would overflow), then focus it if asked.
  useLayoutEffect(() => {
    if (!sub) return;
    const node = flyoutRef.current;
    if (flyout && node) {
      const row = panelRef.current?.querySelector<HTMLElement>(`[data-submenu-page="${CSS.escape(sub.pageId)}"]`);
      const panel = panelRef.current?.getBoundingClientRect();
      if (!row || !panel) return;
      const rowTop = row.getBoundingClientRect().top;
      const width = node.getBoundingClientRect().width;
      const right = panel.right + FLYOUT_GAP;
      const left = right + width + VIEWPORT_GUTTER <= window.innerWidth ? right : Math.max(VIEWPORT_GUTTER, panel.left - FLYOUT_GAP - width);
      const maxHeight = Math.max(0, window.innerHeight - 2 * VIEWPORT_GUTTER);
      const height = Math.min(node.scrollHeight, maxHeight);
      const top = Math.max(VIEWPORT_GUTTER, Math.min(rowTop, window.innerHeight - VIEWPORT_GUTTER - height));
      Object.assign(node.style, { top: `${top}px`, left: `${left}px`, maxHeight: `${maxHeight}px`, visibility: "visible" });
    }
    if (!focusSubOnOpen.current) return;
    focusSubOnOpen.current = false;
    const container = sub.mode === "flyout" ? node : panelRef.current?.querySelector("[data-submenu-drill]");
    const links = Array.from(container?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []);
    (links.find((link) => link.getAttribute("aria-current") === "page") ?? links[0])?.focus();
  }, [flyout, sub, position]);

  const onSubKeyDown = (event: ReactKeyboardEvent<HTMLElement>, pageId: string) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      closeSubTo(pageId);
      return;
    }
    const links = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[href]"));
    const index = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (event.key === "Tab") {
      const step = submenuTabStep(index, links.length, event.shiftKey);
      if (step === "stay") return;
      event.preventDefault();
      event.stopPropagation();
      if (step === "back") { closeSubTo(pageId); return; }
      // Forwards off the last bot: continue with the page row after this one, else leave the menu.
      const rows = Array.from(panelRef.current?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []);
      const rowLink = panelRef.current?.querySelector<HTMLAnchorElement>(`[data-submenu-page="${CSS.escape(pageId)}"] a[href]`);
      const following = rowLink ? rows[rows.indexOf(rowLink) + 1] : undefined;
      clearSubTimer();
      setSub(null);
      if (following) following.focus(); else tabOutOfMenu(false);
      return;
    }
    const next = event.key === "ArrowDown" ? index + 1
      : event.key === "ArrowUp" ? index - 1
        : event.key === "Home" ? 0
          : event.key === "End" ? links.length - 1
            : null;
    if (next === null || links.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    links[(next + links.length) % links.length]?.focus();
  };

  // Bot lists run long: compact rows, still 40 px tall for a finger on a phone.
  const renderSubEntry = (entry: NavSubmenuEntry) => {
    const tone = toneOf(item.tone);
    return (
      <li key={entry.key}>
        <Link
          href={entry.href}
          prefetch={false}
          aria-current={entry.current ? "page" : undefined}
          onClick={() => { entry.onSelect?.(); hideNow(); }}
          style={{ "--tone-tint": tint(tone.hover, 0.14), "--tone-ring": tint(tone.active, 0.6), ...(entry.current ? { color: tone.active, background: tint(tone.hover, 0.18) } : {}) } as CSSProperties}
          className={`flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 text-label outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--tone-ring)] pointer-fine:min-h-8 ${
            entry.current ? "" : "text-white/85 hover:bg-[var(--tone-tint)] hover:text-white focus-visible:bg-[var(--tone-tint)]"
          }`}
        >
          <span aria-hidden="true" className="flex shrink-0">{entry.icon}</span>
          <span className="min-w-0 flex-1 truncate py-0.5 font-medium leading-snug">{entry.label}</span>
          {entry.current ? <Check className="h-3.5 w-3.5 shrink-0" style={{ color: tone.active }} aria-hidden="true" /> : null}
        </Link>
      </li>
    );
  };

  // One checked row: the page the route is on, not every page that lights for it.
  const currentPage = closestActivePage(pathname, pages.filter((page) => hrefQueryMatches(page.href, search)));

  // The pointer behind the coming chevron click; null for keyboard activation.
  const chevronPointer = useRef<string | null>(null);
  const renderPage = (page: ResolvedMainMenuItem) => {
    const link = <NavPanelLink page={page} active={page.id === currentPage?.id} sectionTone={item.tone} onClick={hideNow} />;
    const pageSub = submenuFor?.(page);
    if (!pageSub || pageSub.entries.length === 0) return <li key={page.id}>{link}</li>;
    const expanded = sub?.pageId === page.id;
    return (
      <li
        key={page.id}
        data-submenu-page={page.id}
        className="flex items-stretch gap-0.5"
        onPointerEnter={(event) => { if (event.pointerType === "mouse") openSub(page.id, "flyout", false); }}
        onPointerLeave={(event) => { if (event.pointerType === "mouse") scheduleSubClose(); }}
      >
        <div className="min-w-0 flex-1">{link}</div>
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={expanded}
          aria-label={pageSub.label}
          title={pageSub.label}
          onPointerDown={(event) => { chevronPointer.current = event.pointerType; }}
          onClick={(event) => {
            const pointer = event.detail === 0 ? null : chevronPointer.current;
            chevronPointer.current = null;
            if (pointer === "mouse") { openSub(page.id, "flyout", false); return; }
            // Touch and narrow screens drill in; a keyboard on a wide screen gets the flyout.
            const wide = window.matchMedia("(min-width: 640px)").matches;
            openSub(page.id, pointer === null && wide ? "flyout" : "drill", pointer === null);
          }}
          className="flex min-h-10 w-10 shrink-0 items-center pointer-fine:min-h-8 pointer-fine:w-8 justify-center rounded-lg text-white/60 outline-none transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-200/70"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </li>
    );
  };

  // With no groups, the section heading would only repeat the pill (Bots › BOTS).
  const hasGroups = item.children.some((entry) => entry.kind !== "LINK");

  // hideNow is a callback the panel calls on click, not a ref read during render.
  // eslint-disable-next-line react-hooks/refs
  const customPanel = open ? panelFor?.(item, hideNow) ?? null : null;
  if (pages.length === 0 && !panelFor) {
    return <>{renderLink(false)}</>;
  }

  return (
    <span
      ref={anchorRef}
      className={`relative select-none [-webkit-touch-callout:none] ${fill ? "flex w-full min-w-0" : "inline-flex shrink-0"}`}
      onPointerEnter={(event) => { if (event.pointerType === "mouse" && (open || mouseCameHere(event))) scheduleOpen(); }}
      onPointerLeave={(event) => { if (event.pointerType === "mouse") scheduleClose(); }}
      onPointerDownCapture={onLinkPointerDown}
      onPointerMoveCapture={(event) => hold.move(event)}
      onPointerUpCapture={(event) => { hold.up(event); }}
      onPointerCancelCapture={() => hold.cancel()}
      onContextMenuCapture={(event) => { if (hold.active || hold.fired) event.preventDefault(); }}
      onClickCapture={onLinkClickCapture}
    >
      {renderLink(open)}
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${item.label} pages`}
        onClick={() => {
          if (open) { hideNow(); return; }
          focusOnOpen.current = true;
          show();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            focusOnOpen.current = true;
            show();
          }
        }}
        className="pointer-events-none absolute bottom-0 left-1/2 h-3 w-4 -translate-x-1/2 opacity-0 outline-none focus-visible:pointer-events-auto focus-visible:opacity-100"
      >
        <ChevronDown className="h-3 w-3 text-cyan-200" aria-hidden="true" />
      </button>

      {open && typeof document !== "undefined"
        ? createPortal(
          <>
          {position ? <NavPanelTabs tab={position.tab} panelLeft={position.left} tone={item.tone} /> : null}
          <div
            ref={panelRef}
            id={panelId}
            data-nav-section-menu={item.id}
            onKeyDown={onPanelKeyDown}
            onPointerEnter={(event) => { if (event.pointerType === "mouse") { clearTimer(); } }}
            onPointerLeave={(event) => { if (event.pointerType === "mouse") scheduleClose(); }}
            className={NAV_PANEL_FLUSH_CLASS}
            style={position
              ? { top: position.top, left: position.left, maxHeight: position.maxHeight, ...navPanelSize(position.tab.width, position.width) }
              : { top: 0, left: 0, visibility: "hidden", ...navPanelSize(0) }}
          >
            {customPanel ?? (drill && sub ? (
              <div data-submenu-drill onKeyDown={(event) => onSubKeyDown(event, sub.pageId)}>
                <button
                  type="button"
                  onClick={() => closeSubTo(sub.pageId)}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 text-caption font-semibold uppercase tracking-[0.12em] outline-none hover:brightness-125 focus-visible:ring-2 focus-visible:ring-cyan-200/70"
                  style={headingStyle(item.tone)}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  {subPage?.label ?? "Back"}
                </button>
                <ul aria-label={drill.label} className="flex flex-col gap-px">
                  {drill.entries.map(renderSubEntry)}
                </ul>
              </div>
            ) : (<>
            {hasGroups ? (
            <Link
              href={item.href}
              prefetch={false}
              onClick={hideNow}
              className="block rounded-md px-2.5 pb-0.5 pt-1 text-caption font-semibold uppercase tracking-[0.12em] outline-none hover:brightness-125 focus-visible:ring-2 focus-visible:ring-cyan-200/70"
              style={headingStyle(item.tone)}
            >
              {item.label}
            </Link>
            ) : null}
            <ul aria-label={`${item.label} pages`} className="flex flex-col gap-px">
              {item.children.map((entry, index) => entry.kind === "LINK"
                ? renderPage(entry)
                : index === 0 && entry.label === item.label
                  // A leading group named like its section ("Chat" in Chat) needs no second heading.
                  ? <li key={entry.id}><ul aria-label={entry.label} className="flex flex-col gap-px">{entry.children.map(renderPage)}</ul></li>
                  : (
                  <li key={entry.id} className="mt-0.5 border-t border-white/[0.06] pt-0.5">
                    <div id={`${panelId}-${entry.id}`} className="px-2.5 pb-0.5 pt-1 text-caption font-semibold uppercase tracking-[0.12em]" style={headingStyle(item.tone)}>
                      {entry.label}
                    </div>
                    <ul aria-labelledby={`${panelId}-${entry.id}`} className="flex flex-col gap-px">
                      {entry.children.map(renderPage)}
                    </ul>
                  </li>
                ))}
            </ul>
            </>))}
          </div>
          {flyout && sub ? (
            <div
              ref={flyoutRef}
              data-nav-submenu={sub.pageId}
              onKeyDown={(event) => onSubKeyDown(event, sub.pageId)}
              onPointerEnter={(event) => { if (event.pointerType === "mouse") { clearSubTimer(); clearTimer(); } }}
              onPointerLeave={(event) => { if (event.pointerType === "mouse") { scheduleSubClose(); scheduleClose(); } }}
              className={NAV_PANEL_FLOATING_CLASS}
              style={{ top: 0, left: 0, visibility: "hidden", ...navPanelSize(180) }}
            >
              <ul aria-label={flyout.label} className="flex flex-col gap-px">
                {flyout.entries.map(renderSubEntry)}
              </ul>
            </div>
          ) : null}
          </>,
          document.body,
        )
        : null}
    </span>
  );
}
