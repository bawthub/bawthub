"use client";

/**
 * Full-screen viewer (TASK-2190; mailbox model TASK-2195). The click that
 * mounted this opened the artifact and marked it read. Closing keeps it.
 * The header offers Mark unread, Archive and Delete (to Trash, with Undo).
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
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, Check, ChevronDown, Download, History, Inbox, Loader2, MailOpen, Maximize2, Minimize2, Trash2, X, ZoomOut } from "lucide-react";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { useBots } from "@/lib/useBots";
import { fillsViewer, usePinchZoom } from "./usePinchZoom";
import {
  MEDIA_MESSAGE, MEDIA_REQUEST, SCROLL_MESSAGE, fetchArtifactText, fetchUploadBlob, folderOf, formatSize, formatWhen, getArtifact,
  isTextKind, kindLabel, listVersions, modifiedAgo, revisionOf, revisionSrc, versionChoices, versionSrc, withMediaBridge,
  withScrollBridge, type FrameScroll, type OpenedArtifact, type PlaygroundArtifact, type VersionChoice,
} from "./api";
import { useMailbox } from "./mailbox";
import { usePlaygroundLive } from "./usePlaygroundLive";
import { useAppStyledHtml } from "./useAppStyledHtml";
import { ArtifactReplyButtons } from "./ArtifactReplyButtons";
import { TaskLink } from "@/app/tasks/TaskLink";

type Props = {
  opened: OpenedArtifact;
  senderName: string;
  onClosed: () => void;
  /** The pane the viewer covers; defaults to the dashboard route pane. */
  anchor?: () => HTMLElement | null;
};

const routePane = () => document.querySelector<HTMLElement>(".workspace-route-pane");

export function PlaygroundViewer({ opened, senderName, onClosed, anchor = routePane }: Props) {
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
  // the same button returns to the pane it was in.
  const [full, setFull] = useState(false);
  const box = full ? null : paneBox;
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
  // Every header action shows a word under its icon (TASK-3610): hover alone doesn't explain it.
  // On a phone each is as wide as its word plus an even share of what's left, so all of them fit at 390.
  const tool = "flex h-12 min-w-11 max-sm:min-w-6 max-sm:grow shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg border border-white/10 px-1.5 max-sm:px-0 text-white/80 hover:bg-white/10";
  const label = "text-caption leading-none whitespace-nowrap";
  // Pinch zoom (TASK-3106): documents, text and images zoom inside the viewer;
  // web pages, PDFs and media keep their own handling.
  const zoomable = artifact.kind === "markdown" || artifact.kind === "text" || artifact.kind === "image";
  const scroller = useRef<HTMLDivElement>(null);
  const zoomBox = useRef<HTMLDivElement>(null);
  const { zoom, reset: resetZoom } = usePinchZoom(scroller, zoomBox, { enabled: zoomable, fill: artifact.kind === "image" });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (full) setFull(false);
        else onClosed();
      }
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClosed, full]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={artifact.title}
      data-testid="playground-viewer"
      className="fixed z-[200] flex flex-col bg-slate-950/97 backdrop-blur-sm"
      style={{
        left: box ? box.left : 0,
        width: box ? box.width : "100%",
        top: box?.top ?? 0,
        height: box?.height ?? "100%",
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <header className="@container flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-white/10 px-3 py-2">
        {/* Phone width: the tools wrap onto their own line so the title stays readable. */}
        <div className="min-w-[min(100%,14rem)] flex-1">
          <div className="flex min-w-0 items-center gap-2">
            {artifact.task_id && (
              <TaskLink taskRef={artifact.task_id} aria-label={`Open card ${artifact.task_id}`} title={`Open card ${artifact.task_id}`} className="shrink-0" />
            )}
            <span className="truncate text-body font-semibold text-white">{artifact.title}</span>
            {updated && (
              <span key={revision} role="status" data-testid="playground-updated"
                className="playground-updated shrink-0 rounded-full border border-emerald-300/40 bg-emerald-400/15 px-2 text-caption text-emerald-100">
                Updated
              </span>
            )}
          </div>
          <div className="truncate text-caption text-white/55">
            {senderName} · {kindLabel(artifact.kind)} · {formatSize(artifact.size_bytes)}
            {revision > 1 && !older ? ` · v${revision}` : ""}
            {artifact.updated_at ? ` · ${modifiedAgo(artifact)}` : ""}
          </div>
          {older && (
            <div data-testid="playground-older" className="truncate text-caption text-amber-200/90">
              Showing v{older.revision} of {revision} (an earlier version)
            </div>
          )}
          {artifact.note && <ViewerNote note={artifact.note} />}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:grow max-sm:justify-between max-sm:gap-0.5">
        {revision > 1 && (
          <VersionPicker artifact={artifact} viewing={older?.revision ?? revision}
            onPick={(choice) => setPicked(choice.latest ? null : choice)} />
        )}
        {zoom > 1 && (
          <button type="button" onClick={resetZoom} aria-label="Fit to screen" title="Fit to screen" className={tool}>
            <ZoomOut className="h-5 w-5" aria-hidden /><span className={label} aria-hidden>Fit</span>
          </button>
        )}
        {/* Replies and approvals name the version on screen, which may be an earlier one. */}
        <ArtifactReplyButtons artifact={older ? { ...artifact, revision: older.revision } : artifact} variant="icons" buttonClassName={tool} iconClassName="h-5 w-5" labelClassName={label} onNavigate={onClosed} />
        <button type="button" onClick={() => setFull((on) => !on)} aria-pressed={full}
          data-testid="playground-fullscreen"
          aria-label={full ? "Exit full screen" : "Full screen"} title={full ? "Exit full screen (Esc)" : "Full screen"} className={tool}>
          {full ? <Minimize2 className="h-5 w-5" aria-hidden /> : <Maximize2 className="h-5 w-5" aria-hidden />}
          <span className={label} aria-hidden>{full ? "Exit" : "Full"}</span>
        </button>
        <button type="button" onClick={() => run("unread")} aria-label="Mark unread" title="Mark unread" className={tool}>
          <MailOpen className="h-5 w-5" aria-hidden /><span className={label} aria-hidden>Unread</span>
        </button>
        <button type="button" onClick={() => run(archived ? "unarchive" : "archive")}
          aria-label={archived ? "Move to Inbox" : "Archive"} title={archived ? "Move to Inbox" : "Archive"} className={tool}>
          {archived ? <Inbox className="h-5 w-5" aria-hidden /> : <Archive className="h-5 w-5" aria-hidden />}
          <span className={label} aria-hidden>{archived ? "Inbox" : "Archive"}</span>
        </button>
        <button type="button" onClick={() => run("trash")} aria-label="Delete" title="Delete (moves to Trash)" className={tool}>
          <Trash2 className="h-5 w-5" aria-hidden /><span className={label} aria-hidden>Delete</span>
        </button>
        <button type="button" onClick={onClosed} aria-label="Close" title="Close" className={tool}>
          <X className="h-5 w-5" aria-hidden /><span className={label} aria-hidden>Close</span>
        </button>
        </div>
      </header>
      <div ref={scroller} data-testid="playground-scroller" className="relative min-h-0 flex-1 overflow-auto"
        style={zoomable ? { touchAction: "pan-x pan-y" } : undefined}>
        <div ref={zoomBox} className={fillsViewer(artifact.kind) ? "h-full" : undefined}>
          {older
            ? <ArtifactBody key={older.revision} kind={older.kind} src={versionSrc(src, older.revision)} revision={1}
                title={artifact.title} filename={older.filename} />
            : <ArtifactBody kind={artifact.kind} src={src} revision={revision} title={artifact.title} filename={artifact.filename} />}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Revision history (TASK-3487): the live revision first and marked Latest,
 * then each earlier one with when and by whom. Read-only: picking one shows
 * it in the viewer. The list loads when the reader opens the menu.
 */
function VersionPicker({ artifact, viewing, onPick }: {
  artifact: PlaygroundArtifact;
  viewing: number;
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
  const menu = useRef<HTMLDivElement>(null);
  // The menu hangs right-aligned under the button; on a narrow screen the
  // button sits mid-bar, so nudge the menu right until it fits on screen.
  const [nudge, setNudge] = useState(0);
  useLayoutEffect(() => {
    if (!open || !menu.current || !box.current) return;
    const right = box.current.getBoundingClientRect().right;
    const overflow = 12 - (right - menu.current.offsetWidth);
    setNudge(overflow > 0 ? overflow : 0);
  }, [open]);
  const { bots } = useBots();
  const nameOf = (slug: string) => bots.find((bot) => bot.slug === slug)?.name ?? slug;
  const versions = useQuery({
    queryKey: ["playground", "versions", artifact.id, revision],
    queryFn: ({ signal }) => listVersions(artifact.id, signal),
    enabled: open,
    staleTime: Infinity,
  });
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
    <div ref={box} className="relative shrink-0"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.nativeEvent.stopPropagation(); // close the menu, not the viewer
        setOpen(false);
      }}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}
        aria-label={`Version history, showing v${viewing} of ${revision}`} title="Version history"
        data-testid="playground-versions"
        className={`flex h-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg border px-2 max-sm:px-1 hover:bg-white/10 ${
          behind ? "border-amber-300/40 text-amber-100" : "border-white/10 text-white/80"}`}>
        <span className="flex items-center gap-1 text-caption leading-none">
          <History className="h-4 w-4 @max-[616px]:hidden" aria-hidden />v{viewing}<ChevronDown className="h-3.5 w-3.5" aria-hidden />
        </span>
        <span className="text-caption leading-none" aria-hidden>Version</span>
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label="Versions" data-testid="playground-version-menu"
          style={nudge ? { right: -nudge } : undefined}
          className="absolute right-0 top-full z-10 mt-1 max-h-[60vh] w-64 max-w-[calc(100vw-1.5rem)] overflow-auto rounded-lg border border-white/10 bg-slate-900 py-1 shadow-xl">
          {choices.map((choice) => (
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
                <span className="block truncate text-caption text-white/55">{formatWhen(choice.at)} · {nameOf(choice.bot)}</span>
              </span>
            </button>
          ))}
          {versions.isLoading && (
            <div className="flex items-center gap-2 px-3 py-2 text-caption text-white/55">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading earlier versions
            </div>
          )}
          {versions.isError && <div className="px-3 py-2 text-caption text-white/55">Couldn't load earlier versions.</div>}
        </div>
      )}
    </div>
  );
}

export type ViewerBox = { left: number; width: number; top?: number; height?: number };

/**
 * Extent of the viewer. In a split (pinned chat beside a page, or several chat
 * panes side by side or stacked) the viewer covers its own pane only, so the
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

function ArtifactBody({ kind, src: contentPath, revision, title, filename }: {
  kind: OpenedArtifact["artifact"]["kind"];
  src: string;
  revision: number;
  title: string;
  filename: string | null;
}) {
  if (isTextKind(kind)) return <TextBody kind={kind} src={contentPath} revision={revision} title={title} />;
  const src = revisionSrc(contentPath, revision);
  switch (kind) {
    case "image":
      return (
        <div className="flex h-full items-center justify-center p-2">
          <img src={src} alt={title} className="max-h-full max-w-full object-contain" />
        </div>
      );
    case "video":
      return (
        <div className="flex h-full items-center justify-center p-2">
          <video src={src} controls autoPlay playsInline className="max-h-full max-w-full" />
        </div>
      );
    case "audio":
      return (
        <div className="flex h-full items-center justify-center p-4">
          <audio src={src} controls autoPlay className="w-full max-w-xl" />
        </div>
      );
    case "pdf":
      return <iframe src={src} title={title} className="h-full w-full border-0 bg-white" />;
    default:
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
}

function TextBody({ kind, src, revision, title }: {
  kind: "html" | "markdown" | "text";
  src: string;
  revision: number;
  title: string;
}) {
  const [state, setState] = useState<{ text: string } | { error: string } | null>(null);
  useEffect(() => {
    // A revision refetches in place: the previous text stays up until the new
    // text arrives, so the scroll container keeps its position.
    const controller = new AbortController();
    fetchArtifactText(src, controller.signal)
      .then((text) => setState({ text }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({ error: error instanceof Error && error.message === "expired" ? "This artifact was deleted." : "Couldn't load it." });
      });
    return () => controller.abort();
  }, [src, revision]);

  if (!state) {
    return <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-white/50" /></div>;
  }
  if ("error" in state) {
    return <div className="flex h-full items-center justify-center text-body text-white/60">{state.error}</div>;
  }
  if (kind === "html") return <StyledHtmlFrame html={state.text} title={title} />;
  if (kind === "markdown") {
    return <div className="pg-doc px-4 py-4"><RichMarkdown content={state.text} /></div>;
  }
  return <pre className="whitespace-pre-wrap break-words px-4 py-4 font-mono text-body text-white/85">{state.text}</pre>;
}

/** Opt-in app styles (TASK-3550) wait for the stylesheet; plain artifacts go straight in. */
function StyledHtmlFrame({ html, title }: { html: string; title: string }) {
  const styled = useAppStyledHtml(html);
  if (styled === null) {
    return <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-white/50" /></div>;
  }
  return <HtmlFrame html={styled} title={title} />;
}

function frameDocument(html: string, scroll: FrameScroll | null): { doc: string; paths: Set<string> } {
  const bridged = withMediaBridge(html);
  return { doc: withScrollBridge(bridged.html, scroll), paths: bridged.paths };
}

/**
 * The sandboxed HTML frame. No allow-same-origin: the page can run its own
 * scripts but can't reach the app's origin, cookies or storage. The frame
 * reports its scroll position, so a revision's new document opens where the
 * reader was. Embedded uploads reach it through the viewer (withMediaBridge),
 * limited to the upload paths its own HTML names.
 */
function HtmlFrame({ html, title }: { html: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const scroll = useRef<FrameScroll | null>(null);
  const media = useRef(new Map<string, Promise<Blob | null>>());
  const allowed = useRef<Set<string>>(new Set());
  useEffect(() => {
    const controller = new AbortController();
    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      const data = event.data as { type?: unknown; x?: unknown; y?: unknown; paths?: unknown } | null;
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
      if (data?.type !== SCROLL_MESSAGE || typeof data.x !== "number" || typeof data.y !== "number") return;
      scroll.current = { x: data.x, y: data.y };
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      controller.abort();
    };
  }, []);
  // Read the last reported position when the document changes, not on every render.
  const [framed, setFramed] = useState(() => frameDocument(html, null));
  const shown = useRef(html);
  useEffect(() => {
    if (shown.current === html) return;
    shown.current = html;
    setFramed(frameDocument(html, scroll.current));
  }, [html]);
  // Layout effect: the allow-list is in place before the new frame's script can ask.
  useLayoutEffect(() => {
    allowed.current = framed.paths;
  }, [framed]);
  return <iframe ref={frame} srcDoc={framed.doc} sandbox="allow-scripts" title={title} className="h-full w-full border-0 bg-white" />;
}

/** The item's description in full: clamped to three lines with a toggle when longer, never cut off. */
function ViewerNote({ note }: { note: string }) {
  const text = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [note]);
  return (
    <div data-testid="playground-note" className="mt-0.5 text-caption text-white/75">
      <div ref={text} className={open ? "max-h-[40vh] overflow-auto whitespace-pre-wrap break-words"
        : "line-clamp-3 whitespace-pre-wrap break-words"}>
        {note}
      </div>
      {(overflows || open) && (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className="text-caption font-medium text-sky-300 hover:text-sky-200">
          {open ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}
