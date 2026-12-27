"use client";

/**
 * The Playground viewer's toolbar (TASK-3801, design TASK-3802): one row of
 * labelled buttons at every width. Those that don't fit move into More, so
 * nothing wraps; Version, Approve and Close always stay in the row.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Archive, Camera, Check, Inbox, Loader2, MailOpen, Maximize2, MessageSquareShare, Minimize2, MoreHorizontal, Reply, Trash2, TriangleAlert, X, ZoomOut } from "lucide-react";
import type { PlaygroundArtifact } from "./api";
import { ApproveButton, useArtifactReply } from "./ArtifactReplyButtons";
import { toolbarLayout, type ToolId } from "./toolbarLayout";
import type { CopyScreenshot, ScreenshotState } from "./useCopyScreenshot";

export const TOOL_SHAPE = "flex h-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg border";
const TOOL_PLAIN = `${TOOL_SHAPE} border-white/10 hover:bg-white/10`;
const LABEL_CLASS = "text-caption leading-none whitespace-nowrap";

const SHOT: Record<ScreenshotState, { Icon: typeof Camera; look?: string; label: string; title: string }> = {
  idle: { Icon: Camera, label: "Screenshot", title: "Copy screenshot" },
  working: { Icon: Loader2, look: "animate-spin", label: "Copying", title: "Copying screenshot…" },
  copied: { Icon: Check, look: "text-emerald-300", label: "Copied", title: "Screenshot copied" },
  saved: { Icon: Check, look: "text-emerald-300", label: "Saved", title: "Screenshot downloaded" },
  failed: { Icon: TriangleAlert, look: "text-amber-300", label: "Failed", title: "Couldn't copy screenshot" },
};

type Tool = { icon: ReactNode; label: string; name: string; title: string; run: (button: HTMLElement) => void; pressed?: boolean; testId?: string };

export function ViewerToolbar({ artifact, version, zoomed, full, archived, screenshot, moreOpen, setMoreOpen, onFit, onFull, onAct, onClose }: {
  /** Carries the revision on screen, so replies and approvals name that one. */
  artifact: PlaygroundArtifact;
  /** The version picker, when there is more than one version. */
  version: ((width: number) => ReactNode) | null;
  zoomed: boolean;
  full: boolean;
  archived: boolean;
  /** Null when what is open can't be copied as a picture. */
  screenshot: CopyScreenshot | null;
  moreOpen: boolean;
  setMoreOpen: (open: boolean) => void;
  onFit: () => void;
  onFull: () => void;
  onAct: (action: "unread" | "archive" | "unarchive" | "trash") => void;
  onClose: () => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const reply = useArtifactReply(artifact);
  const { shown, folded, gap, widthOf, split } = toolbarLayout(width, (id) =>
    id === "version" ? !!version : id === "fit" ? zoomed : id === "shot" ? !!screenshot : ["approve", "reply", "chat"].includes(id) ? !!reply : true);
  const menuOpen = moreOpen && folded.length > 0;

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const opener = more.current;
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !opener?.contains(target)) setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      // Closing removes the focused item; give focus back to More, unless something else took it.
      if (document.activeElement === document.body || !document.activeElement) opener?.focus({ preventScroll: true });
    };
  }, [menuOpen, setMoreOpen]);

  const icon = "h-5 w-5";
  const shot = SHOT[screenshot?.state ?? "idle"];
  const tools: Partial<Record<ToolId, Tool>> = {
    ...(reply && {
      reply: { icon: <Reply className={icon} aria-hidden />, label: "Reply", name: reply.quickReplyLabel, title: "Quick reply", run: reply.quickReply },
      chat: { icon: <MessageSquareShare className={icon} aria-hidden />, label: "In chat", name: reply.inChatLabel, title: "Reply in chat", run: reply.replyInChat },
    }),
    fit: { icon: <ZoomOut className={icon} aria-hidden />, label: "Fit", name: "Fit to screen", title: "Fit to screen", run: onFit },
    full: {
      icon: full ? <Minimize2 className={icon} aria-hidden /> : <Maximize2 className={icon} aria-hidden />,
      label: full ? "Exit" : "Full", name: full ? "Exit full screen" : "Full screen",
      title: full ? "Exit full screen (Esc)" : "Full screen", run: onFull, pressed: full, testId: "playground-fullscreen",
    },
    ...(screenshot && {
      shot: { icon: <shot.Icon className={`${icon} ${shot.look ?? ""}`} aria-hidden />, label: shot.label, name: shot.title, title: shot.title, run: screenshot.copy, testId: "playground-screenshot" },
    }),
    unread: { icon: <MailOpen className={icon} aria-hidden />, label: "Unread", name: "Mark unread", title: "Mark unread", run: () => onAct("unread") },
    archive: archived
      ? { icon: <Inbox className={icon} aria-hidden />, label: "Inbox", name: "Move to Inbox", title: "Move to Inbox", run: () => onAct("unarchive") }
      : { icon: <Archive className={icon} aria-hidden />, label: "Archive", name: "Archive", title: "Archive", run: () => onAct("archive") },
    trash: { icon: <Trash2 className={icon} aria-hidden />, label: "Delete", name: "Delete", title: "Delete (moves to Trash)", run: () => onAct("trash") },
    close: { icon: <X className={icon} aria-hidden />, label: "Close", name: "Close", title: "Close", run: onClose },
  };

  const button = (id: ToolId) => {
    const style = { width: widthOf(id) };
    if (id === "version") return version?.(style.width);
    if (id === "approve") {
      return reply && (
        <ApproveButton artifact={artifact} bot={reply.bot} variant="tool" style={style}
          className={`${TOOL_PLAIN} text-white/80`} onSent={onClose} />
      );
    }
    if (id === "more") {
      return (
        <button ref={more} type="button" onClick={() => setMoreOpen(!menuOpen)} aria-haspopup="menu" aria-expanded={menuOpen}
          aria-label="More actions" title="More" data-testid="playground-more" style={style}
          className={`${TOOL_PLAIN} text-white/80 ${menuOpen ? "bg-white/10" : ""}`}>
          <MoreHorizontal className={icon} aria-hidden /><span className={LABEL_CLASS} aria-hidden>More</span>
        </button>
      );
    }
    const tool = tools[id];
    return tool && (
      <button type="button" onClick={(event) => tool.run(event.currentTarget)} aria-label={tool.name} title={tool.title}
        aria-pressed={tool.pressed} aria-expanded={id === "reply" ? reply?.replying : undefined}
        data-testid={tool.testId} style={style} className={`${TOOL_PLAIN} ${id === "trash" ? "text-rose-300" : "text-white/80"}`}>
        {tool.icon}<span className={LABEL_CLASS} aria-hidden>{tool.label}</span>
      </button>
    );
  };

  return (
    <div ref={row} role="group" aria-label="Viewer actions" data-testid="playground-toolbar"
      className="relative z-10 flex shrink-0 items-center border-b border-white/[0.07] px-2 py-1.5" style={{ gap }}>
      {/* Nothing until the row is measured, so it never paints one arrangement and swaps to another. */}
      {width > 0 && shown.map((id) => (
        <div key={id} className={`shrink-0 ${id === split ? "ml-auto" : ""}`}>{button(id)}</div>
      ))}
      {menuOpen && (
        <div ref={menu} role="menu" aria-label="More actions" data-testid="playground-more-menu"
          className="absolute right-2 top-full mt-1 max-h-[60vh] w-52 overflow-auto rounded-lg border border-white/15 bg-slate-900 p-1 shadow-xl">
          {folded.map((id) => {
            const tool = tools[id];
            return tool && (
              <button key={id} type="button" role="menuitem"
                data-testid={tool.testId}
                // The screenshot takes a moment: its row stays up to show how it went.
                onClick={() => { if (id !== "shot") setMoreOpen(false); tool.run(more.current!); }}
                className={`flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-body hover:bg-white/10 ${
                  id === "trash" ? "text-rose-300" : "text-white/85"} ${id === "trash" && folded.length > 1 ? "border-t border-white/10" : ""}`}>
                {tool.icon}{tool.title.replace(/ \(.*\)$/, "")}
              </button>
            );
          })}
        </div>
      )}
      {reply?.popover}
    </div>
  );
}
