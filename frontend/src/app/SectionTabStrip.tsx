"use client";

// A section's pages as plain text tabs (TASK-1514): the section bar
// (SecondaryNav). One rule for a narrow bar (TASK-2168): the tabs that fit
// show in order, the rest go behind "More ▾" (lib/tabOverflow). The active tab
// always shows, and the tabs never collapse into a lone picker.
// Settings' row is its groups instead (TASK-4960): the same plain text, each
// dropping its pages down on hover, click or tap, sliding sideways when narrow.

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChevronDown } from "lucide-react";
import Link from "@/lib/AppLink";
import { usePathname } from "@/lib/routing";
import {
  activeGroupMember,
  groupTriggerLabel,
  isMainMenuEntryActive,
  isMainMenuItemActive,
} from "@/lib/navigation/main";
import type { ResolvedMainMenuEntry, ResolvedMainMenuGroup, ResolvedMainMenuItem } from "@/lib/navigation/types";
import { applyTabFit, fitTabs, tabFitKey, type MeasuredTabFit } from "@/lib/tabOverflow";
import { useMouseDragScroll } from "@/lib/toolbarScroll";
import { edgeFadeMask, scrollToReveal } from "@/lib/ui/ViewTabs";
import NavGroupMenu from "./_components/NavGroupMenu";

/** Gap between tabs (gap-1); fitTabs counts it. */
const TAB_GAP_PX = 4;

// 44px tall for touch; the active tab is underlined, not boxed, so tabs read
// as navigation and the page's controls keep the visual weight.
const TAB_BASE =
  "relative inline-flex h-11 shrink-0 scroll-mx-5 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-label font-medium outline-none transition-colors " +
  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40 " +
  "after:pointer-events-none after:absolute after:inset-x-2.5 after:bottom-1 after:h-0.5 after:rounded-full after:transition-colors";

/** Text-tab look shared with page-owned section bars (Repos lenses). */
export function tabClass(active: boolean, open = false) {
  return `${TAB_BASE} ${
    active
      ? "text-white after:bg-cyan-300"
      : open
        ? "text-white/90 after:bg-transparent"
        : "text-white/60 hover:text-white/90 after:bg-transparent"
  }`;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronDown
      className={`h-3.5 w-3.5 shrink-0 opacity-70 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
      aria-hidden="true"
    />
  );
}

/** Links only: a group's members take its place. */
function flattenLinks(entries: readonly ResolvedMainMenuEntry[]): ResolvedMainMenuItem[] {
  return entries.flatMap((entry) => (entry.kind === "LINK" ? [entry] : entry.children));
}

/** A menu of links that is not in the main menu itself (More). */
function syntheticGroup(id: string, label: string, icon: string, children: ResolvedMainMenuItem[]): ResolvedMainMenuGroup {
  return { kind: "GROUP", id, label, description: "", icon, tone: "slate", children };
}

function TabEntry({ entry, pathname, hover }: { entry: ResolvedMainMenuEntry; pathname: string; hover: boolean }) {
  if (entry.kind === "LINK") {
    const active = isMainMenuItemActive(pathname, entry);
    return (
      <Link
        href={entry.href}
        title={entry.description || undefined}
        aria-current={active ? "page" : undefined}
        className={tabClass(active)}
      >
        {entry.label}
      </Link>
    );
  }
  return (
    <NavGroupMenu
      group={entry}
      hover={hover}
      triggerClassName={({ activeMember, open }) => tabClass(Boolean(activeMember), open)}
      renderTrigger={({ open, label }) => (
        <>
          {label}
          <Chevron open={open} />
        </>
      )}
    />
  );
}

export default function SectionTabStrip({ entries, dropdowns = false }: {
  entries: readonly ResolvedMainMenuEntry[];
  /** Every entry is a group that drops down on hover; a narrow row slides sideways, with no More. */
  dropdowns?: boolean;
}) {
  return <OverflowTabs entries={entries} pathname={usePathname()} dropdowns={dropdowns} />;
}

const sameFit = (a: MeasuredTabFit | null, b: MeasuredTabFit) =>
  a !== null && a.key === b.key && a.fit.visible.join() === b.fit.visible.join() && a.fit.overflow.join() === b.fit.overflow.join();

/**
 * The tabs that fit, then More. Widths come from a hidden copy of every tab
 * (and More) laid out at natural size, so a hidden tab can be measured.
 * Drop-downs all show, and the strip scrolls to the one the page is in.
 */
function OverflowTabs({ entries, pathname, dropdowns }: { entries: readonly ResolvedMainMenuEntry[]; pathname: string; dropdowns: boolean }) {
  const stripRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLSpanElement>(null);
  // Keyed by the list it was measured for: the render after the list changes
  // ignores the old indexes rather than reading past the new list.
  const [measured, setMeasured] = useState<MeasuredTabFit | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const dragScroll = useMouseDragScroll();
  const measureEdges = useCallback(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const next = { left: strip.scrollLeft > 1, right: strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1 };
    setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);
  const key = tabFitKey(entries);
  const active = entries.findIndex((entry) => isMainMenuEntryActive(pathname, entry));

  // Measured before paint: on mount, on navigation (the active tab and group
  // labels change), and whenever the strip or a tab's natural width changes.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    const ghost = ghostRef.current;
    if (!strip || !ghost) return;
    const measure = () => {
      if (dropdowns) {
        const current = ghost.children[active] as HTMLElement | undefined;
        if (current) strip.scrollLeft = scrollToReveal(strip.scrollLeft, strip.clientWidth, current.offsetLeft, current.offsetLeft + current.offsetWidth);
        measureEdges();
        return;
      }
      const widths = [...ghost.children].map((el) => el.getBoundingClientRect().width);
      const moreWidth = moreRef.current?.getBoundingClientRect().width ?? 0;
      const next = { key, fit: fitTabs({ widths, active, moreWidth, available: strip.clientWidth, gap: TAB_GAP_PX }) };
      setMeasured((current) => (sameFit(current, next) ? current : next));
    };
    const observer = new ResizeObserver(() => flushSync(measure));
    observer.observe(strip);
    observer.observe(ghost);
    measure();
    return () => observer.disconnect();
  }, [active, key, dropdowns, measureEdges]);

  const { visible, overflow } = dropdowns ? { visible: entries, overflow: [] } : applyTabFit(entries, measured);
  const mask = dropdowns ? edgeFadeMask(edges.left, edges.right) : undefined;
  const more = syntheticGroup("section-more", "More", "more", flattenLinks(overflow));

  return (
    <div
      ref={stripRef}
      {...(dropdowns ? { ...dragScroll, onScroll: measureEdges } : null)}
      className={`relative flex min-w-0 flex-1 items-center gap-1 ${dropdowns ? "overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" : "overflow-hidden"}`}
      style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
    >
      {visible.map((entry) => <TabEntry key={entry.id} entry={entry} pathname={pathname} hover={dropdowns} />)}
      {more.children.length > 0 ? (
        <NavGroupMenu
          group={more}
          triggerClassName={({ activeMember, open }) => tabClass(Boolean(activeMember), open)}
          renderTrigger={({ open }) => (
            <>
              More
              <Chevron open={open} />
            </>
          )}
        />
      ) : null}
      {/* SecondaryNavRows reads this box: its width is every tab spelled out. */}
      <div ref={ghostRef} aria-hidden data-natural-tabs className="pointer-events-none invisible absolute left-0 top-0 flex w-max gap-1">
        {entries.map((entry) => (
          <span key={entry.id} className={TAB_BASE}>
            {entry.kind === "LINK" ? entry.label : groupTriggerLabel(entry, activeGroupMember(pathname, entry))}
            {entry.kind === "GROUP" ? <Chevron open={false} /> : null}
          </span>
        ))}
      </div>
      <span ref={moreRef} aria-hidden className={`${TAB_BASE} pointer-events-none invisible absolute! left-0 top-0`}>
        More
        <Chevron open={false} />
      </span>
    </div>
  );
}
