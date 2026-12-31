"use client";

/**
 * One Playground item in the list (TASK-4484): its task, the bot that made it
 * and whether it still needs the user. One line where the list is at least
 * 620px wide, all columns from 1000px, two lines on a phone.
 */
import {
  Check, CircleCheck, Eye, FileAudio, FileCode2, FileImage, FileText, FileVideo, Loader2, Paperclip, type LucideIcon,
} from "lucide-react";
import { TaskLink } from "@/app/tasks/TaskLink";
import { BotChip } from "@/lib/bots/BotChip";
import type { getPalette } from "@/lib/botColorUtils";
import { timeAgo } from "@/lib/dates";
import type { BotRecord } from "@/lib/useBots";
import { kindLabel, modifiedAgo, revisionOf, type PlaygroundArtifact, type PlaygroundKind, type PlaygroundView } from "./api";
import { approvalOf, approverName, useApprovals } from "./approveArtifact";
import { RowActions, TrashActions } from "./RowActions";

export type RowAction = "read" | "unread" | "archive" | "unarchive" | "trash" | "restore";

const KIND_ICON: Record<PlaygroundKind, LucideIcon> = {
  image: FileImage, video: FileVideo, audio: FileAudio, pdf: FileText,
  html: FileCode2, markdown: FileText, text: FileText, file: Paperclip,
};

const COLUMNS = "@[620px]:grid @[620px]:grid-cols-[44px_minmax(0,1fr)_88px_84px_84px_72px] @[620px]:gap-x-2 "
  + "@[1000px]:grid-cols-[44px_minmax(0,1.15fr)_minmax(0,1fr)_100px_92px_104px_56px_150px] @[1000px]:gap-x-3.5";

export function ListHeader() {
  return (
    <div className={`hidden min-h-9 items-center border-b border-white/8 pr-1.5 text-caption text-white/50 ${COLUMNS}`}>
      <span className="col-start-2">Item</span>
      <span className="hidden @[1000px]:block">Note</span>
      <span>Task</span>
      <span>Made by</span>
      <span>Status</span>
      <span className="hidden text-right @[1000px]:block">Age</span>
    </div>
  );
}

function statusOf(item: PlaygroundArtifact, approved: boolean, botName: (slug: string) => string): { word: string; by?: string; title: string; look: string; Icon: LucideIcon } | null {
  if (approved) {
    const by = approverName(item, botName);
    return { word: "Approved", by: by ? `by ${by}` : undefined, title: by ? `Approved by ${by}` : "This version is approved", look: "text-emerald-300", Icon: Check };
  }
  if (item.card_state === "needs_you") {
    const last = Math.max(0, ...(item.approved_revisions ?? []));
    const by = last ? approverName({ ...item, revision: last }, botName) : null;
    return { word: "Needs you", look: "text-amber-300", Icon: Eye,
      title: last ? `v${last} was approved${by ? ` by ${by}` : ""}; this is v${revisionOf(item)}` : `${item.task_id ?? "Its task"} is waiting for you to look at this` };
  }
  return item.card_state === "done" ? { word: "Done", title: `${item.task_id} is finished`, look: "text-white/60", Icon: CircleCheck } : null;
}

export function Row({ item, view, bot, name, botName, palette, busy, daysLeft, confirming, onOpen, onAct, onAskDelete, onCancelDelete, onDelete, selecting, selected, onToggle }: {
  selecting: boolean;
  selected: boolean;
  onToggle?: () => void;
  item: PlaygroundArtifact;
  view: PlaygroundView;
  bot: BotRecord | undefined;
  name: string;
  botName: (slug: string) => string;
  palette: ReturnType<typeof getPalette>;
  busy: boolean;
  daysLeft: number | null;
  confirming: boolean;
  onOpen: () => void;
  onAct: (action: RowAction) => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}) {
  const Icon = KIND_ICON[item.kind] ?? Paperclip;
  const unread = item.status === "unopened";
  const approved = useApprovals((s) => approvalOf(item, s.steps) === "approved");
  const status = view === "trash" ? null : statusOf(item, approved, botName);
  // The question takes the place of what it would cover: maker and countdown, or the age where all columns show.
  const asking = view === "trash" && confirming && !selecting;
  return (
    <li className={`relative grid grid-cols-[44px_minmax(0,1fr)_auto] items-center @[620px]:min-h-[46px] @[620px]:pr-1.5 ${COLUMNS} ${unread ? "bg-white/[0.035]" : ""}`}
      data-testid="playground-row" data-unread={unread || undefined}>
      <label className="relative z-[1] row-span-2 flex size-11 cursor-pointer items-center justify-center rounded-lg hover:bg-white/10 @max-[345px]:self-start @[620px]:row-span-1">
        <input type="checkbox" className="size-4 accent-sky-400" checked={selected} disabled={!onToggle}
          aria-label={`Select ${item.title}`} onChange={onToggle} />
        {unread && <span className="absolute left-0.5 h-[7px] w-[7px] rounded-full bg-sky-400" role="img" aria-label="Unread" />}
      </label>
      <button
        type="button"
        onClick={selecting ? onToggle : onOpen}
        disabled={busy || (selecting ? !onToggle : view === "trash")}
        title={!selecting && view === "trash" ? "Restore it to open" : item.title}
        className={`flex min-h-9 min-w-0 items-center gap-[7px] pt-1.5 text-left text-body disabled:cursor-default @[620px]:min-h-[46px] @[620px]:pt-0 ${
          unread ? "font-semibold text-white" : "text-white/75"}`}
      >
        <Icon className="h-3.5 w-3.5 shrink-0 text-white/45" role="img" aria-label={kindLabel(item.kind)} />
        <span className="truncate">{item.title}</span>
        {revisionOf(item) > 1 && <small className="shrink-0 text-caption font-normal text-white/45">v{revisionOf(item)}</small>}
      </button>
      <span className="hidden truncate text-body text-white/65 @[1000px]:block" title={item.note ?? undefined}>{item.note}</span>
      {/* The narrowest phones start this line under the checkbox, so a short bot name fits. */}
      <span className="col-start-2 row-start-2 flex min-h-11 min-w-0 items-center gap-[5px] whitespace-nowrap @max-[345px]:-ml-1.5 @max-[345px]:gap-[3px] @[620px]:contents">
        {item.task_id
          ? <TaskLink taskRef={item.task_id} className={`min-h-11 items-center ${asking ? "hidden @[345px]:inline-flex" : "inline-flex"}`} />
          : <span className="hidden text-white/35 @[620px]:inline" role="img" aria-label="No task">—</span>}
        <span className={`min-w-0 ${asking ? "hidden @[1000px]:block" : ""}`}>
          <BotChip name={name} avatar={bot?.avatar} avatarRender={bot?.avatar_render} palette={palette} size="xs" variant="plain" truncateName title={name} />
        </span>
        <span className={`${asking ? "hidden @[1000px]:flex" : "flex"} min-w-0 items-center gap-1 text-caption ${status?.look ?? "text-white/60"}`} title={status?.title} data-testid="playground-row-status">
          {status && <status.Icon className="hidden h-3.5 w-3.5 shrink-0 @[620px]:block" aria-hidden />}
          {status?.by ? <span className="min-w-0 leading-tight"><span className="block">{status.word}</span><span className="block truncate">{status.by}</span></span>
            : status?.word ?? (daysLeft !== null ? `${daysLeft}d left` : null)}
        </span>
      </span>
      <time className={`col-start-3 row-start-1 pl-1.5 pr-2 pt-1.5 text-right text-caption tabular-nums text-white/50 @[620px]:col-auto @[620px]:row-auto @[620px]:hidden @[1000px]:p-0 ${asking ? "" : "@[1000px]:block"}`}
        title={modifiedAgo(item)} data-testid="playground-row-time">
        {busy ? <Loader2 className="inline h-3 w-3 animate-spin" /> : timeAgo(item.updated_at ?? item.created_at, undefined, { short: true })}
      </time>
      <span className={`relative row-start-2 flex items-center justify-end @[620px]:gap-0.5 ${asking
        ? "col-start-2 col-end-4 justify-self-end @[620px]:col-start-4 @[620px]:col-end-7 @[620px]:row-start-1 @[1000px]:col-start-7 @[1000px]:col-end-9"
        : "col-start-3 @[620px]:col-auto @[620px]:row-auto"}`}>
        {selecting ? null : view === "trash"
          ? <TrashActions item={item} confirming={confirming} onAct={onAct} onAskDelete={onAskDelete} onCancelDelete={onCancelDelete} onDelete={onDelete} />
          : <RowActions item={item} archived={view === "archive"} onAct={onAct} />}
      </span>
    </li>
  );
}
