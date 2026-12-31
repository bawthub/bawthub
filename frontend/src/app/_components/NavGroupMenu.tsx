"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "@/lib/routing";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { activeGroupMember, groupTriggerLabel } from "@/lib/navigation/main";
import type { ResolvedMainMenuGroup, ResolvedMainMenuItem } from "@/lib/navigation/types";
import { flushAnchor, navPanelLeft, navPanelSize, VIEWPORT_GUTTER, NAV_PANEL_FLOATING_CLASS, NAV_PANEL_FLUSH_CLASS, NavPanelLink, NavPanelTabs, type NavPanelTab } from "./navPanel";
import { useNavMenuOpen } from "./useNavMenuOpen";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";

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
 *
 * With `hover` a mouse over the trigger opens it too, and leaving closes it.
 */
export default function NavGroupMenu({
  group,
  triggerClassName,
  renderTrigger,
  triggerProps,
  hover = false,
}: {
  group: ResolvedMainMenuGroup;
  triggerClassName: (state: NavGroupTriggerState) => string;
  renderTrigger: (state: NavGroupTriggerState) => ReactNode;
  /** Extra attributes for the trigger (e.g. data-* for host styling). */
  triggerProps?: Record<`data-${string}`, string | undefined>;
  /** Drop down when the mouse is over the trigger. */
  hover?: boolean;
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

  // The pointer that produced the coming click.
  const pointerType = useRef<string | null>(null);
  const { show, hide, triggerHover, panelHover } = useNavMenuOpen({
    open,
    setOpen,
    // A mouse click focuses the trigger as well; only keyboard focus counts there.
    holdsFocus: () => Boolean(panelRef.current?.contains(document.activeElement) || triggerRef.current?.matches(":focus-visible")),
  });

  const place = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const floor = rect.width;
    if (panelRef.current) Object.assign(panelRef.current.style, navPanelSize(floor));
    const width = panelRef.current?.getBoundingClientRect().width ?? floor;
    // Downward panels hang flush off the bar, under a tab from the trigger.
    const { top, tab } = flushAnchor(triggerRef.current!);
    const left = navPanelLeft(tab, width);
    const below = window.innerHeight - rect.bottom - PANEL_OFFSET - VIEWPORT_GUTTER;
    const above = rect.top - PANEL_OFFSET - VIEWPORT_GUTTER;
    const panelHeight = panelRef.current?.scrollHeight ?? 0;
    // Open downward unless it would not fit and there is more room above.
    if (panelHeight > below && above > below) {
      const maxHeight = Math.max(0, above);
      setPosition({ top: rect.top - PANEL_OFFSET - Math.min(panelHeight, maxHeight), left, maxHeight, floor });
    } else {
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
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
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
  }, [open, place, setOpen]);
  useOverlayEscape(open, () => { hide(); triggerRef.current?.focus(); });

  const openWithFocus = () => {
    focusOnOpen.current = true;
    show();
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

  const onTriggerClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    // Hovering just opened it, so a mouse click must not shut it again.
    // A keyboard click has detail 0.
    const mouse = event.detail > 0 && pointerType.current === "mouse";
    if (open && !(hover && mouse)) { hide(); return; }
    // A trigger tapped at the edge of a sideways row slides fully into view.
    if (!mouse) triggerRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    show();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onPointerDown={(event) => { pointerType.current = event.pointerType; }}
        onClick={onTriggerClick}
        {...(hover ? triggerHover : null)}
        onKeyDown={onTriggerKeyDown}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${state.label}, ${group.children.length} pages`}
        // A tooltip would land on the panel hovering opens.
        title={hover ? undefined : group.description || state.label}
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
            {...(hover ? panelHover : null)}
            className={position && !position.tab ? NAV_PANEL_FLOATING_CLASS : NAV_PANEL_FLUSH_CLASS}
            style={position
              ? { top: position.top, left: position.left, maxHeight: position.maxHeight, ...navPanelSize(position.floor) }
              : { top: 0, left: 0, visibility: "hidden", ...navPanelSize(0) }}
          >
            <ul aria-label={group.label} className="flex flex-col gap-px">
              {group.children.map((member) => (
                <li key={member.id}>
                  <NavPanelLink page={member} active={member.id === activeMember?.id} sectionTone={group.tone} onClick={hide} />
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
