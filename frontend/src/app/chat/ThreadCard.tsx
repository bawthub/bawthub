import { Check, GitBranch, Loader2, Lock, Pencil, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import type { ThreadMeta } from "./threads/useThreadStore";
import { TaskLink } from "@/app/tasks/TaskLink";
import { timeAgo } from "@/lib/dates";
import {
  formatExactDateTime,
  formatThreadDuration,
  threadPreview,
} from "./threads/threadPresentation";
import { formatModelName } from "./modelLabel";
import { initiatorLabel } from "./threads/sessionLabel";

interface ThreadCardProps {
  thread: ThreadMeta;
  selected: boolean;
  renaming: boolean;
  renameDraft: string;
  deleting: boolean;
  /** The open rename or remove was sent and has no answer yet. */
  saving: boolean;
  onSelect: () => void;
  onStartRename: () => void;
  onRenameDraftChange: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onStartDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}

function compactCount(value: number, suffix: string): string {
  return `${value} ${suffix}`;
}

const TASK_REFERENCE_RE = /\bTASK-\d+\b/gi;

function textWithTaskLinks(text: string) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(TASK_REFERENCE_RE)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push(text.slice(cursor, index));
    const taskRef = match[0].toUpperCase();
    parts.push(
      <TaskLink
        key={`${taskRef}-${index}`}
        taskRef={taskRef}
        className="pointer-events-auto relative z-10 rounded-sm font-mono font-semibold text-violet-200 underline decoration-violet-300/35 underline-offset-2 hover:text-violet-100 focus:outline-none focus:ring-2 focus:ring-violet-300/55"
      >
        {taskRef}
      </TaskLink>,
    );
    cursor = index + match[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.length > 0 ? parts : text;
}

export default function ThreadCard({
  thread,
  selected,
  renaming,
  renameDraft,
  deleting,
  saving,
  onSelect,
  onStartRename,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  onStartDelete,
  onConfirmDelete,
  onCancelDelete,
}: ThreadCardProps) {
  const duration = formatThreadDuration(thread);
  const initiator = initiatorLabel(thread.initiatedBy);
  const model = formatModelName(thread.model);
  const preview = threadPreview(thread);
  const exactActivity = formatExactDateTime(thread.lastActivityAt);

  if (renaming) {
    return (
      <div className="rounded-xl border border-violet-300/25 bg-violet-400/8 p-2.5">
        <label className="sr-only" htmlFor={`thread-title-${thread.id}`}>
          Conversation name
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id={`thread-title-${thread.id}`}
            autoFocus
            value={renameDraft}
            readOnly={saving}
            onChange={(event) => onRenameDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") onCommitRename();
              if (event.key === "Escape") onCancelRename();
              event.stopPropagation();
            }}
            className="h-11 min-w-0 flex-1 rounded-lg border border-white/15 bg-black/15 px-3 text-reading text-white/90 outline-none read-only:text-white/55 focus:border-violet-300/50 focus:ring-2 focus:ring-violet-400/20 sm:text-body"
          />
          <button type="button" aria-label={saving ? "Saving name" : "Save name"} disabled={saving} onClick={onCommitRename} className="flex h-11 w-11 items-center justify-center rounded-lg text-emerald-300 hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-emerald-300/50 disabled:cursor-not-allowed disabled:opacity-50">
            {saving ? <Loader2 size={17} className="animate-spin motion-reduce:animate-none" /> : <Check size={17} />}
          </button>
          <button type="button" aria-label="Cancel rename" onClick={onCancelRename} className="flex h-11 w-11 items-center justify-center rounded-lg text-white/60 hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-white/40">
            <X size={17} />
          </button>
        </div>
      </div>
    );
  }

  if (deleting) {
    return (
      <div className="rounded-xl border border-red-400/25 bg-red-400/8 p-3">
        <p className="truncate text-body font-medium text-white/90">Remove “{thread.title}”?</p>
        <p className="mt-0.5 text-caption text-white/55">Hidden from this list, not erased from storage.</p>
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" onClick={onCancelDelete} className="min-h-11 rounded-lg px-3 text-body text-white/70 hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-white/40">Cancel</button>
          <button type="button" aria-label={saving ? "Removing" : undefined} disabled={saving} onClick={onConfirmDelete} className="relative min-h-11 rounded-lg bg-red-400/15 px-3 text-body font-medium text-red-200 hover:bg-red-400/25 focus:outline-none focus:ring-2 focus:ring-red-300/60 disabled:cursor-not-allowed disabled:opacity-60">
            {/* The word keeps its room under the spinner, so the button keeps its width. */}
            <span className={saving ? "invisible" : undefined}>Remove</span>
            {saving ? <Loader2 size={17} className="absolute inset-0 m-auto animate-spin motion-reduce:animate-none" /> : null}
          </button>
        </div>
      </div>
    );
  }

  return (
    <article className={`group relative min-h-14 rounded-xl border px-3 py-1.5 transition-colors ${selected ? "border-violet-300/30 bg-violet-400/12" : "border-white/8 bg-white/[0.025] hover:border-white/15 hover:bg-white/[0.055]"}`}>
      <button
        type="button"
        data-thread-row
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        aria-label={`Open conversation ${thread.title}`}
        className="absolute inset-0 rounded-xl focus:outline-none focus:ring-2 focus:ring-inset focus:ring-violet-300/50"
      />
      <h3 className={`relative z-10 truncate text-reading font-medium leading-5 text-white/90 pointer-events-none ${thread.status === "active" ? "pr-12" : "pr-[5.75rem]"}`} title={thread.title}>
        {textWithTaskLinks(thread.title)}
      </h3>
      <div className={`relative z-10 mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap pointer-events-none ${thread.status === "active" ? "pr-12" : "pr-[5.75rem]"}`}>
        {preview ? <span className="min-w-0 flex-1 truncate text-caption leading-4 text-white/52" title={preview}>{textWithTaskLinks(preview)}</span> : null}
        <div className="flex shrink-0 items-center gap-1 text-caption leading-4 text-white/42">
          <span className="shrink-0 text-white/55" title={exactActivity}>{timeAgo(thread.lastActivityAt, undefined, { dateAfterWeek: true })}</span>
          <span aria-hidden="true" className="text-white/20">·</span>
          <span className="shrink-0">{compactCount(thread.messageCount, "msg")}</span>
          <span aria-hidden="true" className="hidden text-white/20 sm:inline">·</span>
          <span className="hidden shrink-0 sm:inline">{compactCount(thread.turnCount, "turn")}</span>
          {duration ? <><span aria-hidden="true" className="hidden text-white/20 sm:inline">·</span><span className="hidden shrink-0 sm:inline">{duration}</span></> : null}
          {model ? <><span aria-hidden="true" className="hidden text-white/20 sm:inline">·</span><span className="hidden max-w-24 truncate font-mono text-caption sm:inline" title={thread.model ?? undefined}>{model}</span></> : null}
          {initiator ? <><span aria-hidden="true" className="text-white/20">·</span><span className="max-w-24 shrink-0 truncate" title={`Started ${initiator}`}>{initiator}</span></> : null}
          {thread.forkedFrom ? <><span aria-hidden="true" className="text-white/20">·</span><span className="inline-flex shrink-0 items-center gap-1"><GitBranch size={10} />fork</span></> : null}
          {thread.private ? <><span aria-hidden="true" className="text-white/20">·</span><span className="inline-flex shrink-0 items-center gap-1 text-amber-200/80"><Lock size={10} />private</span></> : null}
        </div>
      </div>

      <div className="hover-reveal absolute right-1.5 top-1 z-20 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <button type="button" aria-label={`Rename ${thread.title}`} onClick={onStartRename} className="flex h-11 w-11 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white/90 focus:outline-none focus:ring-2 focus:ring-white/40 sm:h-9 sm:w-9"><Pencil size={14} /></button>
        {thread.status !== "active" ? <button type="button" aria-label={`Remove ${thread.title}`} onClick={onStartDelete} className="flex h-11 w-11 items-center justify-center rounded-lg text-white/55 hover:bg-red-400/10 hover:text-red-200 focus:outline-none focus:ring-2 focus:ring-red-300/50 sm:h-9 sm:w-9"><Trash2 size={14} /></button> : null}
      </div>
    </article>
  );
}
