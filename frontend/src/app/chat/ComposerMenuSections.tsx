"use client";

import React from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, MessageSquare, Volume2 } from "lucide-react";
import { ViewTabs, viewPanelId, viewTabId } from "@/lib/ui/ViewTabs";
import { useSheetPullToClose } from "./useSheetPullToClose";

/**
 * TASK-2804: the composer "…" menu is one page (Chat) plus a Voice view for
 * bots with voice. Chat holds the rare settings under one "More settings".
 */
export type ComposerMenuSectionId = "main" | "voice";

export const COMPOSER_MENU_SECTIONS: ReadonlyArray<{
  id: ComposerMenuSectionId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "main", label: "Chat", icon: MessageSquare },
  { id: "voice", label: "Voice", icon: Volume2 },
];

/** Reordering a visible subset keeps every other tile in its saved slot. */
export function mergeSubsetOrder(full: readonly string[], subset: readonly string[]): string[] {
  const members = new Set(subset);
  let i = 0;
  return full.map((k) => (members.has(k) ? subset[i++] : k));
}

/** `base` is per menu instance (React.useId), so two open menus never share IDs. */
export const menuTabId = (base: string, id: ComposerMenuSectionId) => viewTabId(base, id);
export const menuPanelId = (base: string) => viewPanelId(base);

/**
 * The section switcher: the app's one tab component (ViewTabs, TASK-2168)
 * at every width. `data-menu-section` lets focus follow a section across
 * layout changes (AnchoredChatActionsPanel).
 */
export function ComposerMenuTabs({ idBase, sections, value, onChange }: {
  idBase: string;
  sections: readonly ComposerMenuSectionId[];
  value: ComposerMenuSectionId;
  onChange: (id: ComposerMenuSectionId) => void;
}) {
  const shown = COMPOSER_MENU_SECTIONS.filter((s) => sections.includes(s.id));
  return (
    <div className="sticky top-0 z-10 border-b border-white/5 bg-slate-950/90 backdrop-blur-md">
      <ViewTabs label="Chat settings" idBase={idBase} value={value} onChange={onChange}
        items={shown.map(({ id, label, icon: Icon }) => ({ key: id, label, icon: <Icon aria-hidden="true" className="h-4 w-4 shrink-0" /> }))}
        wrapTab={(key, tab) => <span data-menu-section={key} className="contents">{tab}</span>} />
    </div>
  );
}

const ROW = "flex min-h-11 w-full items-center gap-2.5 border-t border-white/5 px-3 first:border-t-0";

/** A setting that is on or off: plain label, visible switch. */
export function MenuSwitchRow({ icon: Icon, label, hint, checked, onChange, disabled, title }: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  title?: string;
}) {
  const id = React.useId();
  return (
    <div className={`${ROW}${disabled ? " opacity-45" : ""}`} title={title}>
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-white/75" />
      <label htmlFor={id} className="min-w-0 flex-1 py-1.5 text-caption text-white/85">
        {label}
        {hint && <span className="block leading-snug text-white/45">{hint}</span>}
      </label>
      <button id={id} type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed">
        <span aria-hidden="true" className={`relative h-5 w-9 rounded-full transition-colors ${checked ? "bg-cyan-500/80" : "bg-white/15"}`}>
          <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-4" : "translate-x-0"}`} />
        </span>
      </button>
    </div>
  );
}

/** A setting that opens an editor or runs a one-off utility. */
export function MenuActionRow({ icon: Icon, iconClassName = "text-white/75", label, value, onClick, disabled, title, popup = false, spin = false }: {
  icon: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  label: string;
  value?: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  /** Opens a dialog: shows a chevron and sets aria-haspopup. */
  popup?: boolean;
  spin?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title} aria-haspopup={popup ? "dialog" : undefined}
      className={`${ROW} text-left text-caption text-white/85 transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-45`}>
      <Icon aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 ${iconClassName}${spin ? " animate-spin" : ""}`} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {value && <span className="shrink-0 text-white/55">{value}</span>}
      {popup && <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-white/40" />}
    </button>
  );
}

/**
 * TASK-2804: the rarely changed settings, collapsed under one row on the
 * menu's Chat page. It starts collapsed each time the menu opens (TASK-2806).
 */
export function MenuDisclosure({ label, open, onToggle, children }: {
  label: string;
  open: boolean;
  onToggle: (next: boolean) => void;
  children: React.ReactNode;
}) {
  const id = React.useId();
  return <>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => onToggle(!open)}
      className={`${ROW} text-left text-caption font-medium text-white/80 transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300/70`}>
      <span className="min-w-0 flex-1">{label}</span>
      <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-white/50 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
    </button>
    <div id={id} hidden={!open} className="border-t border-white/5">{open && children}</div>
  </>;
}

/** A small heading inside a section. */
export function MenuGroupHeading({ children }: { children: React.ReactNode }) {
  return <h3 className="px-3 pb-1 pt-2.5 text-caption font-medium uppercase tracking-wide text-white/40">{children}</h3>;
}

/**
 * Touch presentation: a portaled card at the lower right (portal because the
 * composer's backdrop-filter makes it a containing block for `fixed`). Taps
 * inside are exempt from the click-outside dismisser via
 * `data-composer-actions-panel`.
 */
export function ComposerActionsSheet({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const backdropRef = React.useRef<HTMLDivElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  // TASK-2806: drag down from the top to close, like a bottom sheet.
  useSheetPullToClose(panelRef, backdropRef, onClose);
  return createPortal(
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[1000] flex items-end justify-end overflow-hidden bg-black/50 p-3"
      style={{
        paddingTop: "max(env(safe-area-inset-top, 0px), 0.75rem)",
        paddingBottom: "max(env(safe-area-inset-bottom, 0px), 0.75rem)",
      }}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        data-composer-actions-panel
        className="chat-settings-popover h-fit max-h-full w-[24rem] max-w-[calc(100vw-1.5rem)] rounded-xl border border-cyan-200/15 shadow-2xl overflow-x-hidden overflow-y-auto overscroll-contain"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
