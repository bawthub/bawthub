"use client";

import React from "react";
import { RefreshCw } from "lucide-react";
import { ConnectionStateDot } from "./ConnectionStateDot";
import { ComposerMenuTabs, menuPanelId, menuTabId, type ComposerMenuSectionId } from "./ComposerMenuSections";

/**
 * Top of the composer menu (TASK-2784): a quick row with the frequent controls
 * plus a small connection dot and the usage status. The full-width connection
 * strip appears only when not connected.
 */
export function ComposerMenuStatusHeader({ status, statusSlot, quick }: { status: string; statusSlot?: React.ReactNode; quick?: React.ReactNode }) {
  const ok = status === "connected";
  const reconnecting = status === "reconnecting";
  const quickRow = (
    <div className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 border-b border-white/5 px-3 py-1.5">
      {quick}
      <div className="ml-auto flex min-w-0 items-center gap-2">
        {ok && <span title="Connected" className="flex items-center"><ConnectionStateDot status={status} /></span>}
        {statusSlot && <div className="flex min-w-0 items-center">{statusSlot}</div>}
      </div>
    </div>
  );
  if (ok) return quickRow;
  return <>
    <div className={`flex min-h-8 items-center gap-2 border-b border-white/5 px-3 py-1.5 ${
      ok ? "bg-emerald-500/[0.06]" : reconnecting ? "bg-amber-500/[0.08]" : "bg-red-500/[0.08]"
    }`}>
      <ConnectionStateDot status={status} />
      <span className={`text-caption font-medium ${
        ok ? "text-emerald-300/80" : reconnecting ? "text-amber-300/80" : "text-red-300/80"
      }`}>
        {ok ? "Connected" : reconnecting ? "Reconnecting..." : "Connection lost"}
      </span>
      <RefreshCw className="w-3 h-3 ml-auto text-amber-300/60 animate-spin" />
    </div>
    {quickRow}
  </>;
}

/**
 * TASK-2659: eases the section area to its content's height, so switching
 * sections never snaps the menu's top edge. No easing on first paint or under
 * prefers-reduced-motion. The outer menu still caps and scrolls the total.
 */
function EasedHeight({ children }: { children: React.ReactNode }) {
  const inner = React.useRef<HTMLDivElement>(null);
  const [height, setHeight] = React.useState<number | null>(null);
  React.useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="overflow-hidden transition-[height] duration-200 ease-out motion-reduce:transition-none"
      style={height === null ? undefined : { height }}>
      <div ref={inner}>{children}</div>
    </div>
  );
}

/**
 * TASK-2616/2659/2804: status, the chat actions, a tab row when there is more
 * than one view, the selected view, then the always-visible footer bar.
 * Opened sections stay mounted (only hidden), so
 * switching is instant and their pickers never refetch or blink empty.
 * Sections in `unmountWhenHidden` own live side effects (audio previews, a
 * voice scan) that must stop on leaving, so they unmount instead.
 * `data-menu-section-block` lets focus follow a section when the menu
 * switches between the wide and narrow presentations (AnchoredChatActionsPanel).
 */
export function ComposerMenuLayout({ header, actions, footer, sections, section, onSection, renderSection, unmountWhenHidden = [] }: {
  header: React.ReactNode;
  actions: React.ReactNode;
  /** TASK-2804: the always-visible bottom bar (Refresh, Call). */
  footer?: React.ReactNode;
  sections: readonly ComposerMenuSectionId[];
  section: ComposerMenuSectionId;
  onSection: (id: ComposerMenuSectionId) => void;
  renderSection: (id: ComposerMenuSectionId) => React.ReactNode;
  unmountWhenHidden?: readonly ComposerMenuSectionId[];
}) {
  const idBase = React.useId();
  // Mount a section the first time it is opened, then keep it (unless it must unmount when hidden).
  const [opened, setOpened] = React.useState<ReadonlySet<ComposerMenuSectionId>>(() => new Set([section]));
  if (!opened.has(section)) setOpened(new Set([...opened, section]));
  const mounted = (id: ComposerMenuSectionId) => id === section || (opened.has(id) && !unmountWhenHidden.includes(id));
  return <>
    {header}
    {actions}
    {sections.length > 1 && <ComposerMenuTabs idBase={idBase} sections={sections} value={section} onChange={onSection} />}
    <EasedHeight>
      {sections.filter(mounted).map((id) => {
        const shown = id === section;
        const tabbed = shown && sections.length > 1;
        return (
          <div key={id} hidden={!shown} data-menu-section-block={id}
            {...(tabbed ? { role: "tabpanel", id: menuPanelId(idBase), "aria-labelledby": menuTabId(idBase, id) } : {})}
            className="flex min-w-0 flex-col pb-1">
            {renderSection(id)}
          </div>
        );
      })}
    </EasedHeight>
    {/* The footer bar pins itself (sticky bottom-0) as the card scrolls. */}
    {footer}
  </>;
}
