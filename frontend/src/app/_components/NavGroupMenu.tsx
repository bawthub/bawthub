"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "@/lib/routing";
import { activeGroupMember, groupTriggerLabel, isMainMenuItemActive } from "@/lib/navigation/main";
import type { ResolvedMainMenuGroup, ResolvedMainMenuItem } from "@/lib/navigation/types";
import { flushAnchor, navPanelSize, headingStyle, NAV_PANEL_FLOATING_CLASS, NAV_PANEL_FLUSH_CLASS, NavPanelLink, NavPanelTabs, type NavPanelTab } from "./navPanel";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";

/** Panels fit their content within these bounds; long labels ellipsize. */
const VIEWPORT_GUTTER = 8;
const PANEL_OFFSET = 6;

export interface NavGroupTriggerState {
  open: boolean;
  /** The member page the route is on, if any. */
  activeMember: ResolvedMainMenuItem | undefined;
  /** "Group" or "Group · Page". */
  label: string;
}

/**
 * A main-menu group (TASK-1356): a trigger button that discloses its member
 * links in a panel portaled to <body>, since every host nav scrolls sideways
 * and would clip it. Disclosure semantics (button + list of links), not an
 * ARIA menu: members are ordinary page links.
 *
 * Keyboard: Enter/Space/ArrowDown open and focus the first link (the active
 * one when the route is inside the group); ArrowUp/ArrowDown/Home/End move
 * between links; Escape closes and returns focus to the trigger; Tab out,
 * an outside press, or navigating closes it.
 */
export default function NavGroupMenu({
  group,
  triggerClassName,
  renderTrigger,
  triggerProps,
}: {
  group: ResolvedMainMenuGroup;
  triggerClassName: (state: NavGroupTriggerState) => string;
  renderTrigger: (state: NavGroupTriggerState) => ReactNode;
  /** Extra attributes for the trigger (e.g. data-* for host styling). */
  triggerProps?: Record<`data-${string}`, string | undefined>;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Any route change closes the panel, back/forward included, so returning to
  // a page never reopens a panel left open there. Adjusted during render
  // (React's pattern for state derived from a prop change), not in an effect,
  // so the panel never paints open on the new route.
  const [openPathname, setOpenPathname] = useState(pathname);
  if (openPathname !== pathname) {
    setOpenPathname(pathname);
    if (open) setOpen(false);
  }
  const [position, setPosition] = useState<{ top: number; left: number; maxHeight: number; floor: number; tab?: NavPanelTab } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const panelId = useId();
  const activeMember = activeGroupMember(pathname, group);
  const state: NavGroupTriggerState = { open, activeMember, label: groupTriggerLabel(group, activeMember) };

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, [setOpen]);

  const place = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const floor = rect.width;
    if (panelRef.current) Object.assign(panelRef.current.style, navPanelSize(floor));
    const width = panelRef.current?.getBoundingClientRect().width ?? floor;
    const left = Math.min(Math.max(VIEWPORT_GUTTER, rect.left), window.innerWidth - width - VIEWPORT_GUTTER);
    const below = window.innerHeight - rect.bottom - PANEL_OFFSET - VIEWPORT_GUTTER;
    const above = rect.top - PANEL_OFFSET - VIEWPORT_GUTTER;
    const panelHeight = panelRef.current?.scrollHeight ?? 0;
    // Open downward unless it would not fit and there is more room above.
    if (panelHeight > below && above > below) {
      const maxHeight = Math.max(0, above);
      setPosition({ top: rect.top - PANEL_OFFSET - Math.min(panelHeight, maxHeight), left, maxHeight, floor });
    } else {
      // Downward panels hang flush off the bar, under a tab from the trigger.
      const { top, tab } = flushAnchor(triggerRef.current!);
      setPosition({ top, left, maxHeight: Math.max(0, window.innerHeight - top - VIEWPORT_GUTTER), floor, tab });
    }
  }, []);

  const links = () => Array.from(panelRef.current?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
  }, [open, place]);

  // Focus after the panel has a position (it renders hidden until placed).
  useEffect(() => {
    if (!open || !position || !focusOnOpen.current) return;
    focusOnOpen.current = false;
    const items = links();
    (items.find((link) => link.getAttribute("aria-current") === "page") ?? items[0])?.focus();
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(true);
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [open, place, close, setOpen]);

  const openWithFocus = () => {
    focusOnOpen.current = true;
    setOpen(true);
  };

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || ((event.key === "Enter" || event.key === " ") && !open)) {
      event.preventDefault();
      if (open) links()[0]?.focus();
      else openWithFocus();
    }
  };

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = links();
    const index = items.indexOf(document.activeElement as HTMLAnchorElement);
    const next = event.key === "ArrowDown" ? index + 1
      : event.key === "ArrowUp" ? index - 1
        : event.key === "Home" ? 0
          : event.key === "End" ? items.length - 1
            : null;
    if (next === null || items.length === 0) return;
    event.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={onTriggerKeyDown}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${state.label}, ${group.children.length} pages`}
        title={group.description || state.label}
        data-active={activeMember ? "true" : "false"}
        data-nav-group={group.id}
        className={triggerClassName(state)}
        {...triggerProps}
      >
        {renderTrigger(state)}
      </button>

      {open && typeof document !== "undefined"
        ? createPortal(
          <>
          {position?.tab ? <NavPanelTabs tab={position.tab} panelLeft={position.left} tone={group.tone} /> : null}
          <div
            ref={panelRef}
            id={panelId}
            onKeyDown={onPanelKeyDown}
            className={position && !position.tab ? NAV_PANEL_FLOATING_CLASS : NAV_PANEL_FLUSH_CLASS}
            style={position
              ? { top: position.top, left: position.left, maxHeight: position.maxHeight, ...navPanelSize(position.floor) }
              : { top: 0, left: 0, visibility: "hidden", ...navPanelSize(0) }}
          >
            <div className="px-2.5 pb-1 pt-1.5 text-caption font-semibold uppercase tracking-[0.12em]" style={headingStyle(group.tone)} aria-hidden="true">
              {group.label}
            </div>
            <ul aria-label={group.label} className="flex flex-col gap-0.5">
              {group.children.map((member) => (
                <li key={member.id}>
                  <NavPanelLink page={member} active={isMainMenuItemActive(pathname, member)} sectionTone={group.tone} onClick={() => setOpen(false)} />
                </li>
              ))}
            </ul>
          </div>
          </>,
          document.body,
        )
        : null}
    </>
  );
}
