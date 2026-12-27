"use client";

import { type FocusEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bookmark, BookmarkCheck, ChevronLeft, Ellipsis } from "lucide-react";
import Link from "@/lib/AppLink";
import { usePathname } from "@/lib/routing";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { NAV_TONE_COLORS, type SecondaryNavTone } from "../SecondaryNav";
import { navigationIconFor } from "../navigationIconRegistry";

export type PhoneNavMoreLink = { id: string; href: string; label: string; icon: string; tone: SecondaryNavTone; active: boolean };

/**
 * The phone top bar's "More" button (TASK-2168 item 5). It holds the sections
 * that don't fit the five slots, then the favorites and the hide-navigation
 * control that used to scroll off the right of the bar.
 */
export default function PhoneNavMore({
  sections,
  favorites,
  bookmark,
  onHideNavigation,
}: {
  sections: PhoneNavMoreLink[];
  favorites: PhoneNavMoreLink[];
  bookmark: { saved: boolean; label: string; disabled: boolean; error: string | null; onToggle: () => void } | null;
  onHideNavigation: () => void;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [openPathname, setOpenPathname] = useState(pathname);
  if (openPathname !== pathname) {
    setOpenPathname(pathname);
    if (open) setOpen(false);
  }
  const [top, setTop] = useState(0);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  // Opened from the keyboard: focus moves into the panel, which is portaled
  // to the end of the page and would otherwise be far down the tab order.
  const focusOnOpen = useRef(false);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    setTop(Math.round(buttonRef.current.getBoundingClientRect().bottom + 6));
    if (focusOnOpen.current) {
      focusOnOpen.current = false;
      panelRef.current?.querySelector<HTMLElement>("a[href], button:not([disabled])")?.focus();
    }
  }, [open]);

  // Leaving the panel by keyboard (Tab past either end) closes it.
  const onPanelBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (!next || panelRef.current?.contains(next) || buttonRef.current?.contains(next)) return;
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      // Tab past either end of the panel returns to More rather than jumping
      // to wherever the portal sits in the page's tab order.
      const items = panelRef.current?.querySelectorAll<HTMLElement>("a[href], button:not([disabled])");
      const atEdge = event.key === "Tab" && items && items.length > 0
        && document.activeElement === (event.shiftKey ? items[0] : items[items.length - 1]);
      if (!atEdge) return;
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  useOverlayEscape(open, () => { setOpen(false); buttonRef.current?.focus(); });

  const activeInside = sections.some((section) => section.active);
  const row = "flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-label transition-colors";

  const renderLink = (link: PhoneNavMoreLink) => {
    const Icon = navigationIconFor(link.icon);
    const color = NAV_TONE_COLORS[link.tone];
    return (
      <Link
        key={link.id}
        href={link.href}
        prefetch={false}
        onClick={() => setOpen(false)}
        aria-current={link.active ? "page" : undefined}
        className={`${row} ${link.active ? "bg-white/[0.08] text-white" : "text-white/80 hover:bg-white/[0.05] hover:text-white"}`}
      >
        <span className="flex shrink-0" style={{ color: link.active ? color.active : color.dim }}>
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <span className="min-w-0 truncate">{link.label}</span>
      </Link>
    );
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={(event) => {
          focusOnOpen.current = !open && event.detail === 0;
          setOpen((value) => !value);
        }}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label="More navigation"
        title="More"
        data-active={activeInside || undefined}
        className={`inline-flex min-h-11 w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
          open || activeInside ? "bg-white/[0.08] text-white" : "text-white/60 hover:bg-white/[0.05] hover:text-white/85"
        }`}
      >
        <Ellipsis className="h-5 w-5" />
        <span className="text-caption font-semibold leading-none">More</span>
      </button>
      {open && typeof document !== "undefined"
        ? createPortal(
          <div
            ref={panelRef}
            id={panelId}
            role="navigation"
            aria-label="More navigation"
            onBlur={onPanelBlur}
            className="app-top-nav-capsule-glass fixed right-2 z-popup flex max-h-[calc(100dvh-5rem)] w-[min(18rem,calc(100vw-1rem))] flex-col gap-0.5 overflow-y-auto rounded-2xl border border-cyan-200/20 p-1.5 shadow-xl"
            style={{ top }}
          >
            {sections.map(renderLink)}
            {bookmark || favorites.length > 0 ? <div className="mx-2 my-1 h-px shrink-0 bg-white/10" /> : null}
            {bookmark ? (
              <button
                type="button"
                onClick={bookmark.onToggle}
                disabled={bookmark.disabled}
                className={`${row} text-white/80 hover:bg-white/[0.05] hover:text-white disabled:cursor-not-allowed disabled:opacity-60`}
                title={bookmark.error ?? undefined}
              >
                {bookmark.saved
                  ? <BookmarkCheck className="h-[18px] w-[18px] shrink-0 text-amber-200" />
                  : <Bookmark className="h-[18px] w-[18px] shrink-0 text-white/50" />}
                <span className="min-w-0 truncate">{bookmark.saved ? `Remove ${bookmark.label} from favorites` : `Add ${bookmark.label} to favorites`}</span>
              </button>
            ) : null}
            {favorites.map(renderLink)}
            <div className="mx-2 my-1 h-px shrink-0 bg-white/10" />
            <button
              type="button"
              onClick={() => { setOpen(false); onHideNavigation(); }}
              className={`${row} text-white/70 hover:bg-white/[0.05] hover:text-white`}
            >
              <ChevronLeft className="h-[18px] w-[18px] shrink-0" />
              <span>Hide navigation</span>
            </button>
          </div>,
          document.body,
        ) : null}
    </>
  );
}
