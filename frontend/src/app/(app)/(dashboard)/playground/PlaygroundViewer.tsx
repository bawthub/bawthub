"use client";

/**
 * Full-screen viewer (TASK-2190; mailbox model TASK-2195). The click that
 * mounted this opened the artifact and marked it read. Closing keeps it.
 * A one-row toolbar (ViewerToolbar) holds the actions; the title, description
 * and sender sit below it (design TASK-3802).
 * Each kind gets its own viewer; HTML runs in a sandboxed frame with no
 * same-origin access to the app.
 *
 * Live revisions (TASK-2625): the sender can revise an artifact in place.
 * The `playground` topic refreshes this artifact's metadata; a higher
 * revision reloads the content where it stands, keeping the scroll position
 * (HTML best-effort; the page's own form state resets), and flashes
 * "Updated".
 */
import { createPortal } from "react-dom";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Download, History, Loader2, ThumbsUp } from "lucide-react";
import { CAPTURE_LISTENER } from "@/lib/pageCapture/listener";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { holdShellFullscreen } from "@/lib/deviceFullscreen";
import { readArtifactPopup } from "@/lib/artifactPopupUrl";
import { guardNavigation } from "@/lib/navigationGuard";
import { useBots } from "@/lib/useBots";
import { useQuietBotMessages } from "@/lib/notifications/botMessages";
import { useHasTouch } from "@/app/chat/viewport/useTouchDevice";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { fillsViewer, usePinchZoom } from "./usePinchZoom";
import {
  FIT_MESSAGE, LINK_MESSAGE, MEDIA_MESSAGE, MEDIA_REQUEST, SCROLL_MESSAGE, STORAGE_CHANGED, STORAGE_READY, STORAGE_SAVE, checkArtifactFile, fetchArtifactText, fetchUploadBlob, folderOf, formatWhen, getArtifact,
  isTextKind, kindLabel, listVersions, modifiedAgo, revisionOf, revisionSrc, versionChoices, versionSrc, withFrameStorage, withMediaBridge,
  withFormsKeptInPage, withScrollBridge, type FrameScroll, type OpenedArtifact, type PlaygroundArtifact, type VersionChoice,
} from "./api";
import { approvalOf, approverName, useApprovals } from "./approveArtifact";
import { useFocusTrap } from "@/app/diffs/useFocusTrap";
import { lockOverlayScroll } from "@/lib/ui/overlayScrollLock";
import { closeTopOverlay } from "@/lib/ui/overlayStack";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useMailbox } from "./mailbox";
import { usePlaygroundLive } from "./usePlaygroundLive";
import type { SavedChange } from "./frameStorage";
import { MAX_SAVED_CHARS, useSavedPage, type SavedPage } from "./savedPage";
import { useAppStyledHtml } from "./useAppStyledHtml";
import { useCopyScreenshot } from "./useCopyScreenshot";
import { useOpenFrameLink } from "./useOpenFrameLink";
import { useViewerBars } from "./useViewerBars";
import { TOOL_SHAPE, ViewerToolbar } from "./ViewerToolbar";
import { TaskLink } from "@/app/tasks/TaskLink";
import RetryButton from "../tasks/_components/RetryButton";
import { formatBytes } from "@/lib/format";

type Props = {
  opened: OpenedArtifact;
  senderName: string;
  onClosed: () => void;
  /** True once it is closing, which may itself step the browser back. */
  leavingRef: RefObject<boolean>;
  /** The pane the viewer covers; null for the whole window. */
  anchor: () => HTMLElement | null;
  /** A task popup is open over it, so Escape is that popup's. */
  covered?: boolean;
};

export function PlaygroundViewer({ opened, senderName, onClosed, leavingRef, anchor, covered = false }: Props) {
  const { content_path: src } = opened;
  // Metadata stays current from the `playground` topic, so a revision shows here live.
  usePlaygroundLive();
  const live = useQuery({
    queryKey: ["playground", "artifact", opened.artifact.id],
    // Throw on a miss so a transient failure keeps the last good metadata.
    queryFn: async ({ signal }) => {
      const next = await getArtifact(opened.artifact.id, signal);
      if (!next) throw new Error("artifact unavailable");
      return next;
    },
    initialData: opened.artifact,
    initialDataUpdatedAt: 0,
  });
  const artifact = live.data ?? opened.artifact;
  const revision = revisionOf(artifact);
  const [firstRevision] = useState(revision);
  const updated = revision > firstRevision;
  // History (TASK-3487): null shows the live revision, a choice an earlier one.
  const [picked, setPicked] = useState<VersionChoice | null>(null);
  const older = picked && picked.revision < revision ? picked : null;
  const paneBox = useViewerBox(anchor);
  // Full screen (TASK-3706): fill the whole window over the chat; Escape or
  // the same button returns to the pane it was in. Only the page shows; the
  // bars come back when the reader asks for them (useViewerBars).
  const [full, setFull] = useState(false);
  const box = full ? null : paneBox;
  const root = useRef<HTMLDivElement>(null);
  const { act } = useMailbox();
  const archived = folderOf(artifact) === "archive";
  // A revision marks it unread (TASK-3487); one that lands while it is open
  // here has been seen, so it reads as read again.
  const seenRevision = updated && artifact.status === "unopened";
  useEffect(() => {
    if (seenRevision) void act(artifact, "read");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per revision seen
  }, [seenRevision, revision]);
  const run = (action: "unread" | "archive" | "unarchive" | "trash") => {
    void act(artifact, action);
    onClosed();
  };
  // One overlay of the viewer's own at a time; Escape closes it before the viewer.
  const [overlay, setOverlay] = useState<"more" | "note" | null>(null);
  const setMoreOpen = useCallback((open: boolean) => setOverlay(open ? "more" : null), []);
  const readAll = useRef<HTMLButtonElement>(null);
  const closeNote = useCallback(() => {
    setOverlay(null);
    readAll.current?.focus({ preventScroll: true });
  }, []);
  const botIcon = useBotIcon();
  // Pinch zoom (TASK-3106): documents, text and images zoom inside the viewer;
  // a web page does it inside its own frame (frameZoom), and says so here.
  const zoomable = artifact.kind === "markdown" || artifact.kind === "text" || artifact.kind === "image";
  const scroller = useRef<HTMLDivElement>(null);
  const zoomBox = useRef<HTMLDivElement>(null);
  const bars = useRef<HTMLDivElement>(null);
  const description = useRef<HTMLDivElement>(null);
  const { zoom, reset: resetZoom } = usePinchZoom(scroller, zoomBox, { enabled: zoomable, fill: artifact.kind === "image" });

  const fitPage = () => zoomBox.current?.querySelector("iframe")?.contentWindow?.postMessage({ type: FIT_MESSAGE }, "*");

  const screenshot = useCopyScreenshot(zoomBox, older?.kind ?? artifact.kind, artifact.title);

  /** Set while the browser's Back finds out what it would close. */
  const browserBack = useRef<"layer" | "item" | null>(null);
  // Escape and the phone's Back undo one thing at a time, full screen before the item itself.
  const goBack = () => {
    if (overlay === "note") closeNote();
    else if (overlay) setOverlay(null);
    else if (full) setFull(false);
    else if (browserBack.current) browserBack.current = "item";
    else onClosed();
  };
  useOverlayEscape(!covered, goBack);
  // The browser's Back, too: it leaves the item only once nothing is open over
  // it (TASK-4290). Reaching the item then only says so: Back itself closes it.
  const id = opened.artifact.id;
  useLayoutEffect(() => guardNavigation((next, _current, back) => {
    if (!back || leavingRef.current || covered || readArtifactPopup(next.search) === id) return true;
    browserBack.current = "layer";
    const closed = closeTopOverlay(window);
    const reached = browserBack.current as "layer" | "item";
    browserBack.current = null;
    return !closed || reached === "item";
  }), [covered, id, leavingRef]);
  // Escape pressed inside the page's own frame closes whatever is on top here, too.
  const onFrameEscape = useCallback(() => { closeTopOverlay(window); }, []);
  useEffect(() => lockOverlayScroll(document.body), []);

  // Focus moves in when it covers the window, and back to what opened it on close.
  const modal = !box;
  const takeFocus = useEffectEvent(() => { if (modal) root.current?.focus({ preventScroll: true }); });
  useEffect(() => {
    const opener = document.activeElement;
    takeFocus();
    return () => {
      const left = document.activeElement;
      if (opener instanceof HTMLElement && opener.isConnected && (!left || left === document.body)) opener.focus({ preventScroll: true });
    };
  }, []);
  useFocusTrap(root, modal);

  // The phone's status bar goes too, where the app can hide it.
  useEffect(() => (full ? holdShellFullscreen() : undefined), [full]);
  // So do the pills for messages between bots; other notices still show.
  useQuietBotMessages(full);

  const kind = older?.kind ?? artifact.kind;
  const { shown, ready, silent, pageZoomed, hide, show } = useViewerBars({
    scroller, content: zoomBox, bars, description, full, frame: kind === "html", frozen: screenshot?.state === "working", onEscape: onFrameEscape,
  });
  // A PDF's own viewer, or another site a link led to, keeps every tap and scroll to itself,
  // so full screen shows a small tab for the way back instead of the hint.
  const keepsGestures = silent || kind === "pdf";
  const touch = useHasTouch();

  return createPortal(
    <div
      ref={root}
      role="dialog"
      // Beside a chat, the chat stays usable.
      aria-modal={modal}
      tabIndex={-1}
      aria-label={artifact.title}
      data-testid="playground-viewer"
      className="fixed z-popup flex flex-col bg-slate-950/97 outline-none backdrop-blur-sm"
      style={{
        left: box ? box.left : 0,
        width: box ? box.width : "100%",
        top: box?.top ?? 0,
        height: box?.height ?? "100%",
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      {/* The bars lie over the content, so they come and go without moving it. */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={bars} data-testid="playground-bars" data-shown={shown}
          // Off screen they stay reachable by keyboard and screen reader, and come back when focus lands on one.
          onFocusCapture={(event) => { if (event.target.matches(":focus-visible")) show(); }}
          onPointerLeave={(event) => { if (full && event.pointerType === "mouse") hide(); }}
          className={`absolute inset-x-0 top-0 z-10 flex max-h-[55%] flex-col bg-slate-950 ${shown ? "shadow-lg shadow-black/30" : ""}`}>
          <ViewerToolbar
            // Replies and approvals name the version on screen, which may be an earlier one.
            artifact={older ? { ...artifact, revision: older.revision } : artifact}
            version={revision > 1 ? (width) => (
              <VersionPicker artifact={artifact} viewing={older?.revision ?? revision} width={width}
                onPick={(choice) => { setPicked(choice.latest ? null : choice); if (!full) show(true); }} />
            ) : null}
            zoomed={kind === "html" ? pageZoomed : zoom > 1} full={full} archived={archived} screenshot={screenshot}
            moreOpen={overlay === "more"} setMoreOpen={setMoreOpen}
            onFit={kind === "html" ? fitPage : resetZoom} onFull={() => setFull((on) => !on)} onAct={run} onClose={onClosed}
          />
          <header className="@container min-h-0 overflow-y-auto border-b border-white/10 px-3 py-2">
            <div className="flex min-w-0 items-start gap-2">
              {artifact.task_id && (
                <TaskLink taskRef={artifact.task_id} aria-label={`Open card ${artifact.task_id}`} title={`Open card ${artifact.task_id}`} className="mt-0.5 shrink-0" />
              )}
              <h2 className="min-w-0 text-reading font-semibold leading-snug text-white [overflow-wrap:anywhere] @md:text-title">{artifact.title}</h2>
              {updated && !older && (
                <span key={revision} role="status" data-testid="playground-updated"
                  className="playground-updated mt-0.5 shrink-0 rounded-full border border-emerald-300/40 bg-emerald-400/15 px-2 text-caption text-emerald-100">
                  Updated
                </span>
              )}
            </div>
            {/* Only at the top: over the content, the title is enough, so useViewerBars folds it (TASK-3916). */}
            <div ref={description} data-testid="playground-description" className="overflow-clip">
              <div className="flow-root">
                {artifact.note && <ViewerNote note={artifact.note} readAll={readAll} onReadAll={() => setOverlay("note")} />}
                <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-caption text-white/60">
                  {botIcon(artifact.sender_bot_id)}
                  <span className="font-medium text-white/80">{senderName}</span>
                  <span>
                    · {older ? formatWhen(older.at) : modifiedAgo(artifact)}
                    {revision > 1 ? ` · v${older?.revision ?? revision}` : ""} · {kindLabel(older?.kind ?? artifact.kind)}
                    {older ? "" : ` · ${formatBytes(artifact.size_bytes)}`}
                  </span>
                </div>
              </div>
            </div>
            {older && (
              <div data-testid="playground-older" className="mt-1 text-label text-amber-200">
                Showing v{older.revision} of {revision} (an earlier version)
              </div>
            )}
          </header>
        </div>
        <div ref={scroller} data-testid="playground-scroller" className="absolute inset-0 overflow-auto"
          style={zoomable ? { touchAction: "pan-x pan-y" } : undefined}>
          {/* Only the page waits out of sight: while it loads, or when it can't, that shows (TASK-4731). */}
          <div ref={zoomBox} className={`${fillsViewer(artifact.kind) ? "h-full" : ""} ${ready ? "" : "[&_iframe]:opacity-0"}`}>
            {older
              ? <ArtifactBody key={older.revision} id={artifact.id} earlier kind={older.kind} src={versionSrc(src, older.revision)} revision={1}
                  title={artifact.title} filename={older.filename} />
              : <ArtifactBody id={artifact.id} kind={artifact.kind} src={src} revision={revision} title={artifact.title} filename={artifact.filename} />}
          </div>
        </div>
        {full && !shown && keepsGestures && (
          <button type="button" onClick={() => show()} aria-label="Show buttons" title="Show buttons"
            className="absolute left-1/2 top-0 z-10 flex h-11 w-16 -translate-x-1/2 items-start justify-center">
            <span className="flex h-7 w-14 items-center justify-center rounded-b-lg bg-slate-950/90 text-white/85"><ChevronDown className="h-5 w-5" aria-hidden /></span>
          </button>
        )}
        {full && !keepsGestures && (
          // Says the way back once, then leaves the page alone.
          <div role="status" data-testid="playground-full-hint"
            className={`playground-full-hint pointer-events-none absolute inset-x-0 top-3 z-[5] flex justify-center px-3 ${shown ? "invisible" : ""}`}>
            <span className="rounded-full border border-white/15 bg-slate-950/90 px-4 py-2 text-center text-body text-white shadow-lg">
              {touch ? "Scroll up or tap the top for the buttons" : "Esc to leave · move to the top for the buttons"}
            </span>
          </div>
        )}
      </div>
      {overlay === "note" && artifact.note && <NoteSheet note={artifact.note} onClose={closeNote} />}
    </div>,
    document.body,
  );
}

/**
 * Revision history (TASK-3487): the live revision first and marked Latest,
 * then each earlier one with when and by whom. Read-only: picking one shows
 * it in the viewer. The list loads when the reader opens the menu.
 */
function VersionPicker({ artifact, viewing, width, onPick }: {
  artifact: PlaygroundArtifact;
  viewing: number;
  width: number;
  onPick: (choice: VersionChoice) => void;
}) {
  const revision = revisionOf(artifact);
  // Open for the revision it was opened on: a new revision closes the menu, so
  // its list is only ever fetched on a click.
  const [openAt, setOpenAt] = useState<number | null>(null);
  const open = openAt === revision;
  const setOpen = (next: boolean | ((was: boolean) => boolean)) =>
    setOpenAt((at) => ((typeof next === "function" ? next(at === revision) : next) ? revision : null));
  const box = useRef<HTMLDivElement>(null);
  const approvals = useApprovals((s) => s.steps);
  const { bots } = useBots();
  const nameOf = (slug: string) => bots.find((bot) => bot.slug === slug)?.name ?? slug;
  const versions = useQuery({
    queryKey: ["playground", "versions", artifact.id, revision],
    queryFn: ({ signal }) => listVersions(artifact.id, signal),
    enabled: open,
    staleTime: Infinity,
  });
  useOverlayEscape(open, () => setOpenAt(null));
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpenAt(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  const choices = versionChoices(artifact, versions.data ?? []);
  const behind = viewing < revision;
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}
        aria-label={`Version history, showing v${viewing} of ${revision}`} title="Version history"
        data-testid="playground-versions"
        style={{ width }}
        className={`${TOOL_SHAPE} hover:bg-white/10 ${
          behind ? "border-amber-300/40 text-amber-100" : "border-white/10 text-white/80"}`}>
        <span className="flex h-5 items-center gap-0.5 text-caption leading-none tabular-nums">
          <History className="h-[15px] w-[15px]" aria-hidden />v{viewing}<ChevronDown className="h-3 w-3" aria-hidden />
        </span>
        <span className="text-caption leading-none" aria-hidden>Version</span>
      </button>
      {open && (
        <div role="menu" aria-label="Versions" data-testid="playground-version-menu"
          className="absolute left-0 top-full z-10 mt-1 max-h-[60vh] w-64 max-w-[calc(100vw-1.5rem)] overflow-auto rounded-lg border border-white/10 bg-slate-900 py-1 shadow-xl">
          {choices.map((choice) => {
            const version = { ...artifact, revision: choice.revision };
            const approved = approvalOf(version, approvals) === "approved";
            const approver = approved ? approverName(version, nameOf) : null;
            return (
            <button key={choice.revision} type="button" role="menuitemradio" aria-checked={choice.revision === viewing}
              onClick={() => { onPick(choice); setOpen(false); }}
              className="flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-white/10">
              <span className="w-4 shrink-0">{choice.revision === viewing && <Check className="h-4 w-4 text-emerald-300" />}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-body text-white">
                  v{choice.revision}
                  {choice.latest && (
                    <span className="rounded-full border border-emerald-300/40 bg-emerald-400/15 px-1.5 text-caption text-emerald-100">Latest</span>
                  )}
                </span>
                <span className="block break-words text-caption text-white/55">{formatWhen(choice.at)} · {nameOf(choice.bot)}</span>
                {approver && <span className="block break-words text-caption text-emerald-300">Approved by {approver}</span>}
              </span>
              {approved && (
                <ThumbsUp role="img" aria-label="Approved" aria-hidden={false} className="h-4 w-4 shrink-0 fill-current text-emerald-300" />
              )}
            </button>
            );
          })}
          {versions.isLoading && (
            <div className="flex items-center gap-2 px-3 py-2 text-caption text-white/55">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading earlier versions
            </div>
          )}
          {versions.isError && (
            <div role="alert" className="flex items-center justify-between gap-2 pl-3 pr-1 text-caption text-white/55">
              Couldn't load earlier versions.
              <RetryButton onRetry={() => void versions.refetch()} retrying={versions.isFetching} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export type ViewerBox = { left: number; width: number; top?: number; height?: number };

/**
 * Extent of the viewer. In a split (pinned chat beside a page, or several chat
 * panes side by side or stacked) the viewer covers one pane only, so the
 * other panes stay usable; with no pane, or one filling the window, it covers
 * the window. A container query does not make a fixed element pane-relative,
 * so the pane's measured box is applied explicitly. ``top``/``height`` are
 * present only for a pane shorter than the window (stacked split).
 */
export function viewerBox(
  pane: { left: number; width: number; top?: number; height?: number } | null,
  viewportWidth: number,
  viewportHeight = Infinity,
): ViewerBox | null {
  if (!pane || pane.width <= 0) return null;
  const partialX = pane.width < viewportWidth - 1;
  const partialY = pane.top !== undefined && pane.height !== undefined && pane.height > 0
    && Number.isFinite(viewportHeight) && pane.height < viewportHeight - 1;
  if (!partialX && !partialY) return null;
  const left = partialX ? Math.max(0, Math.round(pane.left)) : 0;
  const box: ViewerBox = { left, width: partialX ? Math.min(Math.round(pane.width), viewportWidth - left) : viewportWidth };
  if (partialY) {
    const top = Math.max(0, Math.round(pane.top!));
    box.top = top;
    box.height = Math.min(Math.round(pane.height!), viewportHeight - top);
  }
  return box;
}

function measureViewerBox(anchor: () => HTMLElement | null): ViewerBox | null {
  const pane = anchor();
  return viewerBox(pane ? pane.getBoundingClientRect() : null, window.innerWidth, window.innerHeight);
}

/** The pane's box, kept current as the split divider or the window moves. */
function useViewerBox(anchor: () => HTMLElement | null): ViewerBox | null {
  const [box, setBox] = useState<ViewerBox | null>(() => (typeof document === "undefined" ? null : measureViewerBox(anchor)));
  useEffect(() => {
    const update = () => setBox((prev) => {
      const next = measureViewerBox(anchor);
      return prev?.left === next?.left && prev?.width === next?.width && prev?.top === next?.top && prev?.height === next?.height ? prev : next;
    });
    const pane = anchor();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    if (pane) observer?.observe(pane);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- measured once per mount
  }, []);
  return box;
}

function ArtifactBody({ id, earlier = false, kind, src: contentPath, revision, title, filename }: {
  id: string;
  /** An earlier version: it sees what the page saved, but never changes it. */
  earlier?: boolean;
  kind: OpenedArtifact["artifact"]["kind"];
  src: string;
  revision: number;
  title: string;
  filename: string | null;
}) {
  if (isTextKind(kind)) return <TextBody id={id} earlier={earlier} kind={kind} src={contentPath} revision={revision} title={title} />;
  const src = revisionSrc(contentPath, revision);
  switch (kind) {
    case "image":
    case "video":
    case "audio":
      return <MediaBody key={src} kind={kind} src={src} title={title} />;
    default:
      return <FileBody key={src} pdf={kind === "pdf"} src={src} title={title} filename={filename} />;
  }
}

/**
 * A PDF or a download. Neither the PDF frame nor a download link says when the
 * server refuses the file (the frame shows its raw error), so it is asked first.
 */
function FileBody({ pdf, src, title, filename }: { pdf: boolean; src: string; title: string; filename: string | null }) {
  const [state, setState] = useState<"checking" | "ready" | "deleted" | "failed">("checking");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    checkArtifactFile(src, controller.signal)
      .then(() => setState("ready"))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState(error instanceof Error && error.message === "expired" ? "deleted" : "failed");
      });
    return () => controller.abort();
  }, [src, attempt]);

  if (state === "checking") return <BodyLoading />;
  if (state === "deleted") return <LoadFailed message={DELETED} />;
  if (state === "failed") return <LoadFailed onRetry={() => { setState("checking"); setAttempt((n) => n + 1); }} />;
  if (pdf) return <iframe src={src} title={title} className="h-full w-full border-0 bg-white" />;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <div className="text-body text-white/75">{filename || title}</div>
      <a
        href={src}
        download={filename || undefined}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-emerald-300/30 bg-emerald-400/10 px-4 text-body text-emerald-100 hover:bg-emerald-400/20"
      >
        <Download className="h-4 w-4" /> Download
      </a>
    </div>
  );
}

const DELETED = "This artifact was deleted.";

function BodyLoading() {
  return <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-white/50" /></div>;
}

function LoadFailed({ message = "Couldn't load it.", onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-1 p-4 text-center text-body text-white/60">
      {message}
      {onRetry && <RetryButton onRetry={onRetry} />}
    </div>
  );
}

function MediaBody({ kind, src, title }: { kind: "image" | "video" | "audio"; src: string; title: string }) {
  const [failed, setFailed] = useState(false);
  // Retry mounts a new element, which requests the file again.
  if (failed) return <LoadFailed onRetry={() => setFailed(false)} />;
  const media = { src, onError: () => setFailed(true) };
  return (
    <div className={`flex h-full items-center justify-center ${kind === "audio" ? "p-4" : "p-2"}`}>
      {kind === "image" ? <img {...media} alt={title} className="max-h-full max-w-full object-contain" />
        : kind === "video" ? <video {...media} controls autoPlay playsInline className="max-h-full max-w-full" />
          : <audio {...media} controls autoPlay className="w-full max-w-xl" />}
    </div>
  );
}

function TextBody({ id, earlier, kind, src, revision, title }: {
  id: string;
  earlier: boolean;
  kind: TextKind;
  src: string;
  revision: number;
  title: string;
}) {
  const [state, setState] = useState<{ text: string } | { deleted: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const saved = useSavedPage(kind === "html" ? id : null);
  useEffect(() => {
    // A revision refetches in place: the previous text stays up until the new
    // text arrives, so the scroll container keeps its position.
    const controller = new AbortController();
    fetchArtifactText(src, controller.signal)
      .then((text) => setState({ text }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({ deleted: error instanceof Error && error.message === "expired" });
      });
    return () => controller.abort();
  }, [src, revision, attempt]);

  if (!state) return <BodyLoading />;
  if ("deleted" in state) {
    return state.deleted ? <LoadFailed message={DELETED} />
      : <LoadFailed onRetry={() => { setState(null); setAttempt((n) => n + 1); }} />;
  }
  // Never without its saved data: it would look empty, and save that over the real thing.
  if (saved.failed) return <LoadFailed onRetry={saved.retry} />;
  if (kind === "html" && !saved.page) return <BodyLoading />;
  return <ArtifactText kind={kind} text={state.text} title={title} saved={saved.page} earlier={earlier} />;
}

export type TextKind = "html" | "markdown" | "text";

type SavedData = {
  /** What the page saved (TASK-4926); without it, it starts empty and nothing is kept. */
  saved?: SavedPage | null;
  earlier?: boolean;
};

/** A page, document or text once its content is here; PlaygroundPicture draws the same. */
export function ArtifactText({ kind, text, title, ...data }: { kind: TextKind; text: string; title: string } & SavedData) {
  if (kind === "html") return <StyledHtmlFrame html={text} title={title} {...data} />;
  if (kind === "markdown") {
    return <div className="pg-doc px-4 py-4"><RichMarkdown content={text} /></div>;
  }
  return <pre className="whitespace-pre-wrap break-words px-4 py-4 font-mono text-body text-white/85">{text}</pre>;
}

/** Opt-in app styles (TASK-3550) wait for the stylesheet; plain artifacts go straight in. */
function StyledHtmlFrame({ html, title, ...data }: { html: string; title: string } & SavedData) {
  // The frame's own width, not the window's: beside a pinned chat it can be phone-wide on a desktop.
  const box = useRef<HTMLDivElement>(null);
  const [phone, setPhone] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => { if (el.clientWidth) setPhone(el.clientWidth < 640); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const styled = useAppStyledHtml(html, phone);
  return (
    <div ref={box} className="h-full w-full">
      {styled === null
        ? <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-white/50" /></div>
        : <HtmlFrame html={styled} title={title} {...data} />}
    </div>
  );
}

function frameDocument(html: string, scroll: FrameScroll | null, saved: SavedPage | null): { doc: string; paths: Set<string> } {
  const bridged = withMediaBridge(html);
  const page = withFormsKeptInPage(withFrameStorage(withScrollBridge(bridged.html, scroll), [...saved?.values ?? []], MAX_SAVED_CHARS));
  return { doc: page + CAPTURE_LISTENER, paths: bridged.paths };
}

/**
 * The sandboxed HTML frame. No allow-same-origin: the page can run its own
 * scripts but can't reach the app's origin, cookies or storage. The frame
 * reports its scroll position, so a revision's new document opens where the
 * reader was. Embedded uploads reach it through the viewer (withMediaBridge),
 * limited to the upload paths its own HTML names. What it saves goes through the
 * viewer too, which keeps it under the item the frame was opened for.
 */
function HtmlFrame({ html, title, saved = null, earlier = false }: { html: string; title: string } & SavedData) {
  const frame = useRef<HTMLIFrameElement>(null);
  const scroll = useRef<FrameScroll | null>(null);
  const media = useRef(new Map<string, Promise<Blob | null>>());
  const allowed = useRef<Set<string>>(new Set());
  const openLink = useOpenFrameLink();
  const followed = useEffectEvent((href: string) => openLink(href, frame.current));
  useEffect(() => {
    if (!saved || earlier) return;
    // How many of the page's own changes had arrived when another was sent to it.
    let heard = 0;
    const post = (changes: SavedChange[], whole: boolean) =>
      frame.current?.contentWindow?.postMessage({ type: STORAGE_CHANGED, changes, whole, heard }, "*");
    const tell = (changes: SavedChange[]) => post(changes, false);
    const onMessage = (event: MessageEvent) => {
      if (!event.source || event.source !== frame.current?.contentWindow) return;
      const data = event.data as { type?: unknown; key?: unknown; value?: unknown; count?: unknown } | null;
      if (data?.type === STORAGE_READY) {
        heard = 0;
        // Anything that changed while the page was loading.
        post([...saved.values], true);
      } else if (data?.type === STORAGE_SAVE && typeof data.key === "string" && typeof data.count === "number"
        && (data.value === null || typeof data.value === "string")) {
        heard = data.count;
        saved.change(data.key, data.value, tell);
      }
    };
    window.addEventListener("message", onMessage);
    const stop = saved.listen(tell);
    return () => { window.removeEventListener("message", onMessage); stop(); };
  }, [saved, earlier]);
  useEffect(() => {
    const controller = new AbortController();
    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      const data = event.data as { type?: unknown; x?: unknown; y?: unknown; zoom?: unknown; picked?: unknown; paths?: unknown; href?: unknown } | null;
      if (data?.type === MEDIA_REQUEST && Array.isArray(data.paths)) {
        for (const path of data.paths) {
          if (typeof path !== "string" || !allowed.current.has(path)) continue;
          let pending = media.current.get(path);
          if (!pending) {
            pending = fetchUploadBlob(path, controller.signal).catch(() => null);
            media.current.set(path, pending);
          }
          void pending.then((blob) => {
            if (blob && frame.current?.contentWindow === target) target.postMessage({ type: MEDIA_MESSAGE, path, blob }, "*");
          });
        }
        return;
      }
      if (data?.type === LINK_MESSAGE && typeof data.href === "string") return followed(data.href);
      if (data?.type !== SCROLL_MESSAGE || typeof data.x !== "number" || typeof data.y !== "number") return;
      const picked = Array.isArray(data.picked) ? data.picked.filter((name) => typeof name === "string") : [];
      // A new document opens at its own size.
      const zoom = typeof data.zoom === "number" ? data.zoom : 1;
      scroll.current = { x: data.x / zoom, y: data.y / zoom, picked };
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      controller.abort();
    };
  }, []);
  // Read the last reported position when the document changes, not on every render.
  const [framed, setFramed] = useState(() => ({ ...frameDocument(html, null, saved), load: 0 }));
  const shown = useRef(html);
  useEffect(() => {
    if (shown.current === html) return;
    shown.current = html;
    setFramed((was) => ({ ...frameDocument(html, scroll.current, saved), load: was.load + 1 }));
  }, [html, saved]);
  // Layout effect: the allow-list is in place before the new frame's script can ask.
  useLayoutEffect(() => {
    allowed.current = framed.paths;
  }, [framed]);
  // A new frame each time: reloading the old one would add a step to the browser's Back (TASK-4273).
  // Native print() targets just this document. Browsers group it with other dialogs;
  // neither that permission nor blob downloads need access to the app's origin.
  // Without allow-forms a page's Save button is dropped before its own submit code runs;
  // withFormsKeptInPage stops a form from going anywhere else (TASK-5099).
  return <iframe key={framed.load} ref={frame} srcDoc={framed.doc} sandbox="allow-scripts allow-forms allow-downloads allow-modals" title={title} className="h-full w-full border-0 bg-white" />;
}

/** The description: up to three lines, then Read all opens the rest over the viewer. */
function ViewerNote({ note, readAll, onReadAll }: { note: string; readAll: RefObject<HTMLButtonElement | null>; onReadAll: () => void }) {
  const text = useRef<HTMLParagraphElement>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el) return;
    const measure = () => {
      // Hidden while scrolled down: keep the last answer, so Read all is there when it returns.
      if (el.clientHeight) setOverflows(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [note]);
  return (
    <div data-testid="playground-note" className="mt-1 flex items-end gap-2">
      <p ref={text} className="line-clamp-3 min-w-0 max-w-[110ch] whitespace-pre-line text-reading leading-normal text-slate-200 [overflow-wrap:anywhere]">
        {note}
      </p>
      {overflows && (
        <button ref={readAll} type="button" onClick={onReadAll} aria-haspopup="dialog" data-testid="playground-read-all"
          className="flex min-h-11 shrink-0 items-center rounded-md px-1 text-body text-sky-300 hover:text-sky-200">
          Read all
        </button>
      )}
    </div>
  );
}

/** The whole description over the viewer, so a long one never pushes the artifact down. */
function NoteSheet({ note, onClose }: { note: string; onClose: () => void }) {
  const sheet = useRef<HTMLElement>(null);
  useFocusTrap(sheet);
  return (
    <div className="absolute inset-0 z-20 grid place-items-center bg-slate-950/70 p-3" onClick={onClose}>
      {/* Focusable, so a click on the text keeps focus (and the trap) inside. */}
      <section ref={sheet} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Description" data-testid="playground-note-sheet"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[80%] w-full max-w-[600px] flex-col overflow-hidden rounded-xl border border-white/15 bg-slate-900 shadow-2xl outline-none">
        <div className="flex shrink-0 items-center justify-between border-b border-white/10 py-1.5 pl-4 pr-2">
          <h3 className="text-reading font-semibold text-white">Description</h3>
          <button type="button" autoFocus onClick={onClose} className="min-h-11 rounded-lg px-3 text-body text-sky-200 hover:bg-white/10">Done</button>
        </div>
        <p tabIndex={0} className="min-h-0 overflow-auto overscroll-contain whitespace-pre-line p-4 text-reading text-slate-200 [overflow-wrap:anywhere]">{note}</p>
      </section>
    </div>
  );
}
