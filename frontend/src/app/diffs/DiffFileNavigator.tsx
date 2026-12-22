"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { FolderGit2, MoreHorizontal, PanelLeftClose, Search, X } from "lucide-react";
import FileTypeIcon from "@/app/_components/FileTypeIcon";
import {
  filterDiffEntryGroups,
  groupDiffEntries,
  splitDiffPath,
  type DiffDocumentEntry,
} from "./document";
import { useFocusTrap } from "./useFocusTrap";

/**
 * One searchable, repository-grouped file navigator for the continuous diff
 * document. Search filters this list only — never the document or any action
 * scope. `rail` sits beside the document; `sheet` is a modal bottom sheet for
 * narrow containers.
 */
/** A labelled action on one file, beside (never inside) the button that opens it. */
export type DiffFileRowAction = { label: string; ariaLabel: string; title?: string; disabled?: boolean; run: () => void };

/** Actions a source offers on its own files. Absent: the list only navigates. */
export interface DiffFileListActions {
  rowAction?: (id: string) => DiffFileRowAction | null;
  /** The list's More menu. `detail` says which files an item covers. */
  menu?: ReadonlyArray<{ key: string; label: string; detail: string; disabled?: boolean; run: () => void }>;
  /** Shown under the files, e.g. the ignored ones. */
  footer?: ReactNode;
}

export interface DiffFileNavigatorProps {
  actions?: DiffFileListActions;
  entries: readonly DiffDocumentEntry[];
  activeId: string | null;
  onSelect: (id: string) => void;
  presentation: "rail" | "sheet";
  /** Sheet: close request (Escape, backdrop, close button). */
  onClose?: () => void;
  /** Rail: collapse control. */
  onCollapse?: () => void;
}

function Counts({ entry }: { entry: DiffDocumentEntry }) {
  if (entry.additions == null || entry.deletions == null) {
    return <span className="text-caption text-white/40">± ?<span className="sr-only"> line counts unknown</span></span>;
  }
  return (
    <span className="flex gap-1 text-caption tabular-nums">
      {entry.additions > 0 && <span className="text-emerald-300">+{entry.additions}</span>}
      {entry.deletions > 0 && <span className="text-rose-300">−{entry.deletions}</span>}
      <span className="sr-only">{entry.additions} additions, {entry.deletions} deletions</span>
    </span>
  );
}

export function DiffFileRowButton({ action }: { action: DiffFileRowAction }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        // The row leaves the list: keep focus in the pane, not on <body>.
        event.currentTarget.closest<HTMLElement>("[data-diff-file-list]")?.focus({ preventScroll: true });
        action.run();
      }}
      disabled={action.disabled}
      aria-label={action.ariaLabel}
      title={action.title}
      className="min-h-11 shrink-0 px-3 text-caption text-white/60 transition-colors hover:bg-white/[0.06] hover:text-white active:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
    >
      {action.label}
    </button>
  );
}

function MoreMenu({ items }: { items: NonNullable<DiffFileListActions["menu"]> }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLElement>("[data-more-item]:not(:disabled)")?.focus();
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);
  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="More file actions"
        className="flex h-11 min-w-11 flex-col items-center justify-center rounded-md px-1 text-caption leading-4 text-white/65 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
      >
        <MoreHorizontal aria-hidden className="h-4 w-4" />
        More
      </button>
      {open && (
        <div id={menuId} role="group" aria-label="File actions" className="absolute right-0 top-full z-20 mt-1 w-64 rounded-xl border border-white/10 bg-slate-900 p-1 shadow-2xl">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              data-more-item
              disabled={item.disabled}
              onClick={() => { setOpen(false); triggerRef.current?.focus(); item.run(); }}
              className="flex min-h-12 w-full flex-col items-start justify-center rounded-lg px-3 py-1.5 text-left text-body text-white/90 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {item.label}
              <span className="text-caption text-white/55">{item.detail}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function NavigatorList({
  actions,
  entries,
  activeId,
  onSelect,
  searchRef,
  headerSlot,
  singleLine,
}: {
  actions?: DiffFileListActions;
  entries: readonly DiffDocumentEntry[];
  activeId: string | null;
  onSelect: (id: string) => void;
  searchRef?: RefObject<HTMLInputElement | null>;
  headerSlot?: ReactNode;
  singleLine: boolean;
}) {
  const [query, setQuery] = useState("");
  const groups = useMemo(() => groupDiffEntries(entries), [entries]);
  const filtered = useMemo(() => filterDiffEntryGroups(groups, query), [groups, query]);
  const activeRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the active file visible in the list without scrolling any ancestor.
  useEffect(() => {
    const list = listRef.current;
    const item = activeRef.current;
    if (!list || !item) return;
    const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const stickyGroupHeader = 32;
    if (top - stickyGroupHeader < list.scrollTop) list.scrollTop = top - stickyGroupHeader;
    else if (top + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + item.offsetHeight - list.clientHeight;
    }
  }, [activeId]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-white/[0.08] p-2">
        {headerSlot}
        <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg bg-slate-950/60 px-2 focus-within:ring-2 focus-within:ring-sky-400/60">
          <Search aria-hidden className="h-4 w-4 shrink-0 text-white/40" />
          <span className="sr-only">Filter files in this list</span>
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              }
            }}
            placeholder={`Filter ${entries.length} files`}
            className="min-w-0 flex-1 bg-transparent text-reading text-white/90 outline-none placeholder:text-white/35 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => { setQuery(""); searchRef?.current?.focus(); }}
              aria-label="Clear file filter"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-white/50 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
            >
              <X aria-hidden className="h-4 w-4" />
            </button>
          )}
        </label>
        {!!actions?.menu?.length && <MoreMenu items={actions.menu} />}
      </div>
      <div ref={listRef} tabIndex={-1} data-diff-file-list className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none">
        {!entries.length && <p className="px-4 py-6 text-center text-body text-white/55">No files to review</p>}
        {entries.length > 0 && filtered.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-body text-white/55">
            <span>No files match “{query}”</span>
            <button
              type="button"
              onClick={() => setQuery("")}
              className="min-h-11 rounded-md border border-white/15 px-3 text-body text-white/80 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
            >
              Clear search
            </button>
          </div>
        )}
        {filtered.map((group) => (
          <section key={group.key} aria-label={`${group.label} files`}>
            <div className="sticky top-0 z-10 flex min-h-8 items-center gap-1.5 border-b border-white/[0.06] bg-slate-900 px-3 text-caption font-semibold uppercase tracking-[0.06em] text-white/60">
              <FolderGit2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-sky-300/70" />
              <span className="min-w-0 flex-1 truncate">{group.label}</span>
              <span className="font-normal tabular-nums text-white/40">{group.items.length}</span>
            </div>
            <ul>
              {group.items.map(({ entry, index }) => {
                const active = entry.id === activeId;
                const { directory, basename } = splitDiffPath(entry.path);
                const rowAction = actions?.rowAction?.(entry.id);
                return (
                  <li key={entry.id} className="flex items-stretch">
                    <button
                      ref={active ? activeRef : undefined}
                      type="button"
                      onClick={() => onSelect(entry.id)}
                      aria-current={active ? "true" : undefined}
                      title={`${entry.repoLabel}/${entry.path}`}
                      className={`flex min-h-11 min-w-0 flex-1 items-start gap-2 border-l-2 px-3 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 motion-reduce:transition-none ${
                        active ? "border-sky-400 bg-sky-400/[0.1]" : "border-transparent hover:bg-white/[0.04]"
                      }`}
                    >
                      <FileTypeIcon path={entry.path} className="mt-0.5 h-4 w-4 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className={`min-w-0 flex-1 ${singleLine ? "truncate whitespace-nowrap" : "break-all"} font-mono text-body font-semibold text-white/90`}>{basename}</span>
                          <Counts entry={entry} />
                        </span>
                        {(directory || entry.snapshotLabel) && (
                          <span className={`block ${singleLine ? "truncate whitespace-nowrap" : "break-all"} font-mono text-caption text-white/50`}>
                            {directory}
                            {entry.snapshotLabel && <span className="font-sans text-white/45">{directory ? " · " : ""}{entry.snapshotLabel}</span>}
                          </span>
                        )}
                      </span>
                      {!rowAction && (
                        <span className="mt-0.5 shrink-0 text-caption tabular-nums text-white/40">
                          {index + 1}/{entries.length}
                        </span>
                      )}
                    </button>
                    {rowAction && <DiffFileRowButton action={rowAction} />}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {actions?.footer}
      </div>
    </div>
  );
}

export default function DiffFileNavigator({
  actions,
  entries,
  activeId,
  onSelect,
  presentation,
  onClose,
  onCollapse,
}: DiffFileNavigatorProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useFocusTrap(sheetRef, presentation === "sheet");

  useEffect(() => {
    if (presentation !== "sheet") return;
    // Fine pointers get the search field; touch keeps the keyboard closed until asked.
    if (window.matchMedia("(pointer: fine)").matches) searchRef.current?.focus();
    else sheetRef.current?.focus();
  }, [presentation]);

  if (presentation === "rail") {
    return (
      <nav aria-label="Changed files" className="flex h-full min-h-0 flex-col border-r border-white/[0.08] bg-slate-900/60">
        <NavigatorList
          actions={actions}
          entries={entries}
          activeId={activeId}
          onSelect={onSelect}
          searchRef={searchRef}
          singleLine
          headerSlot={onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              aria-label="Hide file list"
              title="Hide file list"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-white/50 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
            >
              <PanelLeftClose aria-hidden className="h-4 w-4" />
            </button>
          )}
        />
      </nav>
    );
  }

  return (
    <div className="absolute inset-0 z-30 flex flex-col justify-end">
      <div
        aria-hidden
        className="absolute inset-0 bg-slate-950/60"
        onMouseDown={onClose}
      />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="diff-file-navigator-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose?.();
          }
        }}
        className="relative flex max-h-[min(85%,40rem)] min-h-[min(60%,24rem)] flex-col rounded-t-2xl border-t border-white/10 bg-slate-900 pb-[env(safe-area-inset-bottom)] shadow-2xl outline-none sm:mx-auto sm:w-full sm:max-w-xl"
      >
        <div className="flex min-h-11 items-center gap-2 px-3 pt-1">
          <h2 id="diff-file-navigator-title" className="min-w-0 flex-1 text-body font-semibold text-white/90">
            Files <span className="font-normal text-white/50">({entries.length})</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close file list"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-white/60 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
          >
            <X aria-hidden className="h-5 w-5" />
          </button>
        </div>
        <NavigatorList actions={actions} entries={entries} activeId={activeId} onSelect={onSelect} searchRef={searchRef} singleLine={false} />
      </div>
    </div>
  );
}
