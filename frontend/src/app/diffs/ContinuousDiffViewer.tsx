"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, FileStack, PanelLeftOpen, SlidersHorizontal, X } from "lucide-react";
import DiffDocumentSection from "./DiffDocumentSection";
import DiffFileNavigator, { type DiffFileListActions } from "./DiffFileNavigator";
import DiffViewMenu from "./DiffViewMenu";
import { documentSignature, documentTotals, splitDiffPath, type DiffDocumentEntry } from "./document";
import { createFetchLimiter } from "./fetchLimiter";
import { diskKey } from "./fileTreeApi";
import FolderCrumbs from "./FolderCrumbs";
import FullFileViewer from "./FullFileViewer";
import { repoFileSource } from "./fullFileSource";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useDirectoryBrowser, type RepoPlace } from "./useDirectoryBrowser";
import { useDiffDocumentNavigation } from "./useDiffDocumentNavigation";
import { useDiffViewPrefs } from "./useDiffViewPrefs";
import { useNearSections } from "./useNearSections";

/**
 * Continuous diff document (TASK-914): every changed file in a scope as one
 * vertically scrolling document. This component is the single vertical scroll
 * owner for code; sections flow naturally inside it. Shells (modal, page)
 * handle overlay/routing; source adapters supply `entries`.
 */

/** Container widths (px) — container-responsive, not viewport-responsive. */
const RAIL_MIN_WIDTH = 1024;
const RAIL_WIDTH = 300;
const SPLIT_MIN_DOCUMENT_WIDTH = 900;
export const MAX_CONCURRENT_DIFF_REQUESTS = 4;

export interface ContinuousDiffViewerProps {
  entries: readonly DiffDocumentEntry[];
  /** Scope label, e.g. "Conversation changes" or "Working tree · all repos". */
  title: string;
  titleId?: string;
  /** Extra scope context under the title (e.g. source explanation). */
  subtitle?: ReactNode;
  initialId?: string | null;
  /** Session-only close/reopen restoration key for this scope. */
  restoreKey?: string | null;
  onClose?: () => void;
  /** `external`: the host renders its own rail (workspace); no built-in rail. */
  navigator?: "auto" | "external";
  /** Hide the Files flyout button (e.g. host rail already visible). */
  hideFilesButton?: boolean;
  leadingControl?: ReactNode;
  headerActions?: ReactNode;
  repoPicker?: ReactNode;
  /** Actions in the file list. They keep the list reachable with no files left. */
  fileActions?: DiffFileListActions;
  /** Open on the file list where it covers the document (no room for the rail). */
  startWithFiles?: boolean;
  onActiveChange?: (id: string) => void;
  /** Host-driven explicit jumps (e.g. workspace rail selection). */
  jumpRequest?: { id: string; nonce: number; focus?: boolean } | null;
  emptyState?: ReactNode;
}

function useContainerSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const width = Math.round(element.clientWidth);
        const height = Math.round(element.clientHeight / 16) * 16;
        setSize((current) => current.width === width && current.height === height ? current : { width, height });
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [ref]);
  return size;
}

/** How many of a file's folders its header has room for, and whether they need a line of their own. */
function folderRoom(documentWidth: number) {
  const below = documentWidth < SPLIT_MIN_DOCUMENT_WIDTH;
  const keep = documentWidth < 368 ? 1 : documentWidth < 530 ? 2 : !below && documentWidth < 1020 ? 3 : Infinity;
  return { below, keep };
}

const iconButton = "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/65 transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:cursor-not-allowed disabled:opacity-30 motion-reduce:transition-none";

/** Keep the previous entries array while the rendered document is unchanged. */
function useStableEntries(entries: readonly DiffDocumentEntry[]) {
  const signature = documentSignature(entries);
  const [stable, setStable] = useState({ signature, entries });
  if (stable.signature !== signature) {
    setStable({ signature, entries });
    return entries;
  }
  return stable.entries;
}

export default function ContinuousDiffViewer({
  entries: rawEntries,
  title,
  titleId,
  subtitle,
  initialId,
  restoreKey,
  onClose,
  navigator = "auto",
  hideFilesButton = false,
  leadingControl,
  headerActions,
  repoPicker,
  fileActions,
  startWithFiles = false,
  onActiveChange,
  jumpRequest,
  emptyState,
}: ContinuousDiffViewerProps) {
  const entries = useStableEntries(rawEntries);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  const filesButtonRef = useRef<HTMLButtonElement>(null);
  const viewButtonRef = useRef<HTMLButtonElement>(null);
  const [limiter] = useState(() => createFetchLimiter(MAX_CONCURRENT_DIFF_REQUESTS));
  const [filesOpen, setFilesOpen] = useState(startWithFiles);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(true);
  const [titleBarHidden, setTitleBarHidden] = useState(false);
  const prefs = useDiffViewPrefs(scrollRef);
  const { width } = useContainerSize(rootRef);
  // Only short landscape screens need the extra space. The file bar stays put,
  // and an upward scroll (or returning near the top) reveals the title again.
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const landscape = window.matchMedia("(max-height: 500px) and (orientation: landscape) and (pointer: coarse)");
    let lastTop = scroll.scrollTop;
    const onScroll = () => {
      const top = scroll.scrollTop;
      if (!landscape.matches || top < 24) setTitleBarHidden(false);
      else if (top > lastTop + 3) setTitleBarHidden(true);
      else if (top < lastTop - 3) setTitleBarHidden(false);
      lastTop = top;
    };
    const onScreenChange = () => {
      lastTop = scroll.scrollTop;
      if (!landscape.matches) setTitleBarHidden(false);
    };
    scroll.addEventListener("scroll", onScroll, { passive: true });
    landscape.addEventListener("change", onScreenChange);
    return () => {
      scroll.removeEventListener("scroll", onScroll);
      landscape.removeEventListener("change", onScreenChange);
    };
  }, []);

  const ids = useMemo(() => entries.map((entry) => entry.id), [entries]);
  const indexById = useMemo(() => new Map(ids.map((id, index) => [id, index])), [ids]);
  const totals = useMemo(() => documentTotals(entries), [entries]);
  const nav = useDiffDocumentNavigation({
    scrollRef,
    contentRef,
    stickyRef,
    ids,
    initialId,
    restoreKey,
    onActiveChange,
  });
  const { near, observe } = useNearSections(scrollRef);

  const railFits = navigator === "auto" && width >= RAIL_MIN_WIDTH;
  const showRail = railFits && railOpen;
  const documentWidth = width - (showRail ? RAIL_WIDTH : 0);
  const splitAvailable = documentWidth >= SPLIT_MIN_DOCUMENT_WIDTH;
  const sideBySide = prefs.splitPreferred && splitAvailable;

  const { registerSection } = nav;
  const onSectionElement = useCallback((id: string, element: HTMLElement | null) => {
    registerSection(id, element);
    observe(id, element);
  }, [observe, registerSection]);

  const { jumpTo } = nav;
  const browser = useDirectoryBrowser(entries, nav.activeId);
  const { preview } = browser;
  const { keep, below } = folderRoom(documentWidth);
  const closeFiles = () => {
    setFilesOpen(false);
    // What opened the sheet may be gone or under a file by now: focus must not fall to the page.
    requestAnimationFrame(() => { if (document.activeElement === document.body) scrollRef.current?.focus({ preventScroll: true }); });
  };
  const openFolder = (folder: RepoPlace) => {
    browser.openFolder(folder);
    if (railFits) setRailOpen(true);
    else setFilesOpen(true);
  };
  // Sections are memoized: hand them one function that never changes.
  const openFolderRef = useRef(openFolder);
  useEffect(() => { openFolderRef.current = openFolder; });
  const onOpenFolder = useCallback((folder: RepoPlace) => openFolderRef.current(folder), []);
  const openFile = (file: RepoPlace) => {
    setFilesOpen(false);
    browser.openFile(file);
  };
  const closeFile = () => {
    browser.closeFile();
    requestAnimationFrame(() => scrollRef.current?.focus({ preventScroll: true }));
  };
  useOverlayEscape(preview != null, closeFile);

  // The host asked for a changed file: the unchanged one on top makes way.
  const [seenJump, setSeenJump] = useState(jumpRequest?.nonce);
  if (seenJump !== jumpRequest?.nonce) {
    setSeenJump(jumpRequest?.nonce);
    browser.showChange();
  }
  const lastJumpNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!jumpRequest || jumpRequest.nonce === lastJumpNonce.current) return;
    lastJumpNonce.current = jumpRequest.nonce;
    jumpTo(jumpRequest.id, { focus: jumpRequest.focus });
  }, [jumpRequest, jumpTo]);

  // Announce membership changes without moving the reader.
  const [announcement, setAnnouncement] = useState("");
  const previousCount = useRef(entries.length);
  useEffect(() => {
    if (previousCount.current === entries.length) return;
    previousCount.current = entries.length;
    setAnnouncement(`Changes updated — ${entries.length} file${entries.length === 1 ? "" : "s"}`);
  }, [entries.length]);

  /** Reading on: the Directory tab goes along again. */
  const resumeFollowing = () => browser.setBrowsing(false);
  const activeIndex = nav.activeId != null ? indexById.get(nav.activeId) ?? -1 : -1;
  const activeEntry = activeIndex >= 0 ? entries[activeIndex] : null;
  const selectFromNavigator = (id: string) => {
    setFilesOpen(false);
    browser.showChange();
    // Let the sheet unmount (and its focus trap restore focus) before jumping,
    // and the document come out from under an open file.
    requestAnimationFrame(() => jumpTo(id));
  };
  const showFilesButton = !hideFilesButton && !showRail && (entries.length > 0 || !!fileActions);
  const canOpenFiles = showFilesButton;

  return (
    <div ref={rootRef} className="relative flex h-full min-h-0 w-full min-w-0 flex-col bg-slate-950">
      <header inert={titleBarHidden} className={`relative z-30 flex shrink-0 items-center gap-1 overflow-hidden bg-slate-900 px-3 sm:px-4 ${titleBarHidden ? "h-0 border-0" : "min-h-14 border-b border-white/10"}`}>
        {leadingControl}
        {railFits && !railOpen && (
          <button type="button" onClick={() => setRailOpen(true)} aria-label="Show file list" title="Show file list" className={iconButton}>
            <PanelLeftOpen aria-hidden className="h-5 w-5" />
          </button>
        )}
        <div className="min-w-0 flex-1 py-3">
          <h2 id={titleId} className="truncate text-body font-semibold text-white/90">{title}</h2>
          <p className="flex flex-wrap items-center gap-x-2 text-caption text-white/55">
            <span>{totals.files} file{totals.files === 1 ? "" : "s"}{entries.length > totals.files ? ` · ${entries.length} diffs` : ""}</span>
            {(totals.additions > 0 || totals.deletions > 0) && (
              <span className="tabular-nums">
                <span className="text-emerald-300"><span aria-hidden>+{totals.additions}</span><span className="sr-only">{totals.additions} additions</span></span>{" "}
                <span className="text-rose-300"><span aria-hidden>−{totals.deletions}</span><span className="sr-only">{totals.deletions} deletions</span></span>
              </span>
            )}
            {totals.unknownCounts > 0 && <span>{totals.unknownCounts} with unknown counts</span>}
            {subtitle}
          </p>
        </div>
        {headerActions}
        {showFilesButton && (
          <button
            ref={filesButtonRef}
            type="button"
            onClick={() => setFilesOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={filesOpen}
            className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-body text-white/80 hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
          >
            <FileStack aria-hidden className="h-4 w-4" />
            Files
          </button>
        )}
        <button
          ref={viewButtonRef}
          type="button"
          data-diff-view-menu-trigger
          onClick={() => setViewMenuOpen((open) => !open)}
          aria-expanded={viewMenuOpen}
          aria-label="View options"
          title="View options"
          className={iconButton}
        >
          <SlidersHorizontal aria-hidden className="h-5 w-5" />
        </button>
        {viewMenuOpen && (
          <DiffViewMenu
            prefs={prefs}
            splitAvailable={splitAvailable}
            onClose={(returnFocus) => {
              setViewMenuOpen(false);
              if (returnFocus) viewButtonRef.current?.focus();
            }}
          />
        )}
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close changes" className={iconButton}>
            <X aria-hidden className="h-5 w-5" />
          </button>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        {showRail && (
          <div className="min-h-0 shrink-0" style={{ width: RAIL_WIDTH }}>
            <DiffFileNavigator
              presentation="rail"
              repoPicker={repoPicker} actions={fileActions}
              entries={entries}
              activeId={nav.activeId}
              onSelect={selectFromNavigator}
              browser={browser}
              onOpenFolder={openFolder}
              onOpenFile={openFile}
              onCollapse={() => setRailOpen(false)}
            />
          </div>
        )}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            inert={preview != null}
            onPointerDownCapture={resumeFollowing}
            onWheelCapture={resumeFollowing}
            onTouchStartCapture={resumeFollowing}
            onKeyDownCapture={resumeFollowing}
            tabIndex={-1}
            aria-label={`${title} — diff document`}
            className="diff-pinch-zoom relative min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain outline-none [overflow-anchor:none]"
          >
            {entries.length > 0 && (
              <div ref={stickyRef} className="floating-glass-surface sticky top-0 z-20 flex min-h-11 items-center gap-1 rounded-b-lg border-b px-1">
                <button type="button" onClick={() => nav.jumpRelative(-1)} disabled={activeIndex <= 0} aria-label="Previous file" className={iconButton}>
                  <ChevronUp aria-hidden className="h-5 w-5" />
                </button>
                {canOpenFiles ? (
                  <button type="button" onClick={() => setFilesOpen(true)}
                    aria-label={activeEntry ? `Current file ${activeEntry.path}, ${activeIndex + 1} of ${entries.length}. Open file list` : "Open file list"}
                    className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 hover:bg-white/[0.05]">
                    <span className="shrink-0 text-caption tabular-nums text-white/55">{activeIndex + 1}/{entries.length}</span>
                    <span className="min-w-0 truncate font-mono text-body font-semibold text-white/90">{activeEntry ? splitDiffPath(activeEntry.path).basename : ""}</span>
                    {activeEntry && <span className="hidden min-w-0 truncate text-caption text-white/45 min-[400px]:inline">{activeEntry.repoLabel}</span>}
                  </button>
                ) : (
                  <div aria-label={activeEntry ? `Current file ${activeEntry.path}, ${activeIndex + 1} of ${entries.length}` : undefined}
                    className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-2">
                    <span className="shrink-0 text-caption tabular-nums text-white/55">{activeIndex + 1}/{entries.length}</span>
                    <span className="min-w-0 truncate font-mono text-body font-semibold text-white/90">{activeEntry ? splitDiffPath(activeEntry.path).basename : ""}</span>
                    {activeEntry && <span className="hidden min-w-0 truncate text-caption text-white/45 min-[400px]:inline">{activeEntry.repoLabel}</span>}
                  </div>
                )}
                <button type="button" onClick={() => nav.jumpRelative(1)} disabled={activeIndex < 0 || activeIndex >= entries.length - 1} aria-label="Next file" className={iconButton}>
                  <ChevronDown aria-hidden className="h-5 w-5" />
                </button>
              </div>
            )}
            <div ref={contentRef}>
              {entries.length === 0 ? (
                emptyState ?? <div className="px-4 py-12 text-center text-body text-white/50">No changed files in this scope</div>
              ) : (
                entries.map((entry, index) => (
                  <DiffDocumentSection
                    key={entry.id}
                    entry={entry}
                    index={index}
                    total={entries.length}
                    onElement={onSectionElement}
                    near={near.has(entry.id)}
                    isJumpTarget={nav.jumpTargetId === entry.id}
                    isActive={nav.activeId === entry.id}
                    sideBySide={sideBySide}
                    lineWrap={prefs.wrap}
                    limiter={limiter}
                    onOpenFolder={onOpenFolder}
                    openFolder={browser.target && diskKey(browser.target)}
                    keepFolders={keep}
                    foldersBelow={below}
                  />
                ))
              )}
              {entries.length > 0 && (
                // Natural height: the document ends at its content. At the bottom
                // the navigation treats the last file as active instead.
                <div className="border-t border-white/10 px-4 py-6 text-center text-caption text-white/40">
                  End of {entries.length} changed file{entries.length === 1 ? "" : "s"}
                </div>
              )}
            </div>
          </div>
          {preview && (
            // Over the document, which keeps its place underneath.
            <div className="absolute inset-0 z-20">
              <FullFileViewer
                key={diskKey(preview)}
                source={repoFileSource(preview, browser.index.files.has(diskKey(preview)) ? "On disk now" : `On disk now · Not changed in these ${entries.every((entry) => entry.source.kind === "commit") ? "commits" : "diffs"}`)}
                back={<button type="button" autoFocus onClick={closeFile} className="flex min-h-11 items-center gap-2 rounded-lg pr-2 text-body text-sky-200 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
                  <ArrowLeft aria-hidden className="h-4 w-4" /> Back to changes
                </button>}
                folders={<FolderCrumbs repoLabel={browser.index.repos.find((repo) => repo.repoId === preview.repoId)?.label ?? ""} path={preview.path} copyPath={preview.path}
                  keep={keep} openFolder={browser.target?.repoId === preview.repoId ? browser.target.path : null}
                  onOpen={(path) => openFolder({ repoId: preview.repoId, path })} />}
              />
            </div>
          )}
        </div>
      </div>

      {filesOpen && width > 0 && !showRail && (
        <DiffFileNavigator
          presentation="sheet"
          repoPicker={repoPicker} actions={fileActions}
          entries={entries}
          activeId={nav.activeId}
          onSelect={selectFromNavigator}
          browser={browser}
          onOpenFolder={openFolder}
          onOpenFile={openFile}
          onClose={closeFiles}
        />
      )}
      <div aria-live="polite" className="sr-only">{announcement}</div>
    </div>
  );
}
