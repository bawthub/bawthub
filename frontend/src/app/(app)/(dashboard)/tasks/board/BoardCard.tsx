"use client";

// One task on the board: the shared task card (TaskCard.tsx) fed from a grid
// row. The grid payload carries step counts, not step rows, so progress is
// the bar only. A click opens the task modal; a drag (BoardDraggable) moves
// the task to another column, or to a place in the focus order (TASK-1380).
// In a lane narrowed by archive, a button at the bottom right archives the
// card (Done) or unarchives it (the Archived drawer) (TASK-1380).

import type { ReactNode } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { ArchiveRestore, Check, CircleDashed, Hourglass, MapPin } from "lucide-react";
import type { BotRecord } from "@/lib/useBots";
import type { BotColorMap } from "@/lib/botColorUtils";
import { getPalette } from "@/lib/botColorUtils";
import {
  TaskCardDetail,
  TaskCardFrame,
  TaskCardHeader,
  TaskCardMeta,
  TaskCardStatusChip,
  TaskStepProgress,
} from "../_components/TaskCard";
import type { AllTasksRow } from "../_components/useTasksGrid";
import { CoordinatorLine } from "../_components/TaskCoordinator";
import { showsCoordinator } from "../_components/taskCoordinatorView";
import { BlockedReason } from "../_components/BlockedReasonDialog";
import { readCheckLinks } from "@/lib/taskCheckLinks";
import { TaskLabels } from "@/app/tasks/TaskLabels";
import type { BoardLane } from "@/lib/taskBoard";
import type { DropSlot } from "./boardModel";
import type { CardDropData } from "./boardDrop";

export function BoardCard({
  task,
  bot,
  colorMap,
  now,
  offFocus = false,
  staleHours,
  archiveTo,
  onArchive,
  onOpen,
}: {
  task: AllTasksRow;
  /** Active work outside the focus order (kanban Doing): marked in amber text. */
  offFocus?: boolean;
  /** TASK-1754: In progress, but no agent turn has worked on it in this many hours. */
  staleHours?: number;
  /** What the card's archive button sets `archived` to; undefined = no button (boardModel archiveToggle). */
  archiveTo?: boolean;
  onArchive?: (archived: boolean) => void;
  bot: BotRecord | undefined;
  colorMap: BotColorMap;
  now: number;
  onOpen: (id: string) => void;
}) {
  const palette = bot ? getPalette(colorMap, bot.color) : null;
  const checkLinks = task.status === "NEEDS_USER" ? readCheckLinks(task.checkLinks) : [];
  return (
    // shrink-0: the column is a scrolling flex stack, and an overflow-hidden
    // card would otherwise be squashed to fit instead of scrolling.
    <TaskCardFrame onOpen={() => onOpen(task.id)} ariaLabel={`${task.shortId}: ${task.title}`} className="shrink-0">
      <TaskCardHeader
        shortId={task.shortId}
        title={task.title}
        palette={palette}
        badge={null}
        bot={bot ? { name: bot.name, avatar: bot.avatar, slug: bot.slug } : null}
        timestamp={Date.parse((task.status === "REVIEW" || task.status === "NEEDS_USER" || archiveTo !== undefined ? task.statusSince : null) ?? task.updatedAt) || null}
        now={now}
      />
      {offFocus && (
        <TaskCardDetail>
          <p className="flex items-center gap-1.5 text-caption font-medium text-amber-300">
            <CircleDashed className="h-3.5 w-3.5 shrink-0" aria-hidden />
            Off focus
          </p>
        </TaskCardDetail>
      )}
      {staleHours !== undefined && (
        <TaskCardDetail>
          <p
            className="flex items-center gap-1.5 text-caption font-medium text-amber-300"
            title={`In progress, but no agent turn has worked on it in ${staleHours}h`}
          >
            <Hourglass className="h-3.5 w-3.5 shrink-0" aria-hidden />
            Stale: no work in {staleHours}h
          </p>
        </TaskCardDetail>
      )}
      {task.status === "BLOCKED" && (
        <TaskCardDetail>
          <BlockedReason status={task.status} reason={task.blockedReason} />
        </TaskCardDetail>
      )}
      {task.status === "WAITING" && task.waitingReason && (
        <TaskCardDetail>
          <p className="truncate text-caption text-sky-200/80" title={task.waitingReason}>
            Waiting on: {task.waitingReason}
          </p>
        </TaskCardDetail>
      )}
      {task.status === "NEEDS_USER" && (
        <TaskCardDetail>
          {checkLinks[0]?.steps[0] && (
            <p className="mb-1.5 line-clamp-4 text-label font-medium text-amber-300 [overflow-wrap:anywhere]">{checkLinks[0].steps[0]}</p>
          )}
          <p className="flex items-start gap-1.5 text-caption font-medium text-sky-200">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {checkLinks.length ? checkLinks[0].label : "Open task for details"}
              {checkLinks.length > 1 && <span className="ml-1 text-white/65">+{checkLinks.length - 1} more</span>}
            </span>
          </p>
        </TaskCardDetail>
      )}
      {task.stepsTotal > 0 && (
        <TaskCardDetail>
          <TaskStepProgress done={task.stepsDone} total={task.stepsTotal} />
        </TaskCardDetail>
      )}
      {task.labels.length > 0 && (
        <TaskCardDetail>
          <TaskLabels labels={task.labels} max={3} />
        </TaskCardDetail>
      )}
      <div className="border-t border-white/[0.06]">
        <TaskCardMeta
          priority={task.priority}
          project={task.project}
          status={
            <TaskCardStatusChip
              status={task.status}
              waitingOn={task.waitingOn}
              waitingReason={task.waitingReason}
              waitingSince={task.waitingSince}
              now={now}
            />
          }
          owner={showsCoordinator(task) && <CoordinatorLine status={task.status} coordinatorBotId={task.coordinatorBotId} />}
        >
            {archiveTo !== undefined && onArchive && (
              <ArchiveButton shortId={task.shortId} archive={archiveTo} onClick={() => onArchive(archiveTo)} />
            )}
        </TaskCardMeta>
      </div>
    </TaskCardFrame>
  );
}

/**
 * Archive (a check: done with it) or unarchive one card. Its own click, press
 * and key events stay off the card, so it neither opens the task nor starts a
 * drag. 44px hit area on touch (touch-hit).
 */
function ArchiveButton({ shortId, archive, onClick }: { shortId: string; archive: boolean; onClick: () => void }) {
  const label = `${archive ? "Archive" : "Unarchive"} ${shortId}`;
  const Icon = archive ? Check : ArchiveRestore;
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <button
      type="button"
      aria-label={label}
      title={archive ? "Archive: hide from Done" : "Unarchive: back to Done"}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onMouseDown={stop}
      onTouchStart={stop}
      onPointerDown={stop}
      onKeyDown={stop}
      className="touch-hit -my-1 -mr-1.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/15 text-white/55 transition-colors hover:border-emerald-300/50 hover:bg-emerald-400/10 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200/70"
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}

/**
 * Makes one board card draggable. Pointer and touch only: the card itself
 * keeps Enter/Space for opening, and the modal changes status by keyboard.
 * While dragging, the board shows the card in a DragOverlay and this slot
 * stays as a faded placeholder. In a focused lane (`slotIn`) the card is also
 * a drop target, so a card can land before or after it; `hint` draws where.
 */
export function BoardDraggable({
  id,
  slotIn,
  hint,
  children,
}: {
  id: string;
  slotIn?: BoardLane;
  hint?: DropSlot["placement"] | null;
  children: ReactNode;
}) {
  const { setNodeRef: setDragRef, listeners, isDragging } = useDraggable({ id });
  const data: CardDropData | undefined = slotIn && { lane: slotIn, cardId: id };
  const { setNodeRef: setDropRef } = useDroppable({ id: `card:${id}`, data, disabled: !slotIn });
  return (
    <div
      ref={(node) => {
        setDragRef(node);
        setDropRef(node);
      }}
      {...listeners}
      className={`relative shrink-0 ${isDragging ? "opacity-30" : ""}`}
    >
      {hint && (
        <span
          aria-hidden
          className={`pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-sky-300 ${hint === "before" ? "-top-[5px]" : "-bottom-[5px]"}`}
        />
      )}
      {children}
    </div>
  );
}
