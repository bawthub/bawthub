"use client";

/**
 * TASK-1529: the focus order in context. Opened from the task popup's focus
 * chip, it lists every focused task in rank order with this task in place, so
 * "Focus #4" is visibly fourth. The gaps between rows place this task there
 * (an anchored before/after move); the arrows on its row, or Alt+Up/Down,
 * move it one place. Another row's title opens that task. A popover at sm and
 * up, a bottom sheet below.
 *
 * Reads the board's grid query and writes through the board's move, so the
 * list reorders at once and snaps back if the server refuses.
 */

import { useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import AnchoredPopover from "@/app/AnchoredPopover";
import { BotAvatar } from "@/app/chat/BotAvatar";
import { useBotColors } from "@/app/chat/useBotColors";
import { TaskTag } from "@/app/tasks/TaskTag";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { getPalette } from "@/lib/botColorUtils";
import { focusOrder } from "@/lib/taskBoard";
import type { FocusOp } from "@/lib/taskFocus";
import { ViewportOverlay } from "@/lib/ui";
import { useTopmostEscape } from "@/lib/ui/topmostEscape";
import { useBots } from "@/lib/useBots";
import TaskStatusIcon, { taskStatusLabel } from "./TaskStatusIcon";
import { focusListEntries, focusOpForSlot, focusStep } from "./taskFocusChip";
import { useTasksGrid, type AllTasksRow } from "./useTasksGrid";

const WIDE = "(min-width: 640px)";

function useWide() {
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return wide;
}

interface Props {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  task: { id: string; shortId: string };
  busy: boolean;
  error: string | null;
  onMove: (op: FocusOp) => void;
  /** Stacking layer; raise it when the list opens from a higher overlay (Spotlight uses z-[2100]). */
  zClassName?: string;
}

export default function TaskFocusList(props: Props) {
  const wide = useWide();
  const { open, onClose, zClassName = "z-[1100]" } = props;
  // The list sits over TaskModal, whose window Escape listener would close the
  // whole popup too. Claim Escape so it closes only the list (popover and sheet).
  useTopmostEscape(open, onClose);
  if (!open) return null;
  if (wide) {
    return (
      <AnchoredPopover open onClose={props.onClose} anchorRef={props.anchorRef} align="left" offset={6}
        className={`floating-glass-surface ${zClassName} w-[min(32rem,calc(100vw-1.5rem))] rounded-xl border border-white/10 shadow-2xl`}>
        <FocusListBody {...props} />
      </AnchoredPopover>
    );
  }
  return (
    <ViewportOverlay onClose={props.onClose} role="dialog" aria-modal="true" aria-label="Focus order"
      className={`fixed inset-0 ${zClassName} flex items-end bg-black/50`}>
      <div className="max-h-[85dvh] w-full overflow-y-auto rounded-t-2xl border-t border-white/10 bg-slate-900 pb-[env(safe-area-inset-bottom)]">
        <FocusListBody {...props} />
      </div>
    </ViewportOverlay>
  );
}

function FocusListBody({ task, busy, error, onMove, onClose }: Props) {
  const grid = useTasksGrid();
  const { bots } = useBots({ includeInactive: true });
  const colorMap = useBotColors();
  const openTask = useTaskModalStore((s) => s.openTask);
  const rows = useMemo(() => grid.data?.tasks ?? [], [grid.data]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const order = useMemo(() => focusOrder(rows), [rows]);
  const focused = order.includes(task.id);
  const { entries, slotAfterLast } = focusListEntries(order, task.id);
  const move = (op: FocusOp | null) => { if (op && !busy) onMove(op); };

  // A gap that would move nothing keeps its height so the rows keep one rhythm.
  const gap = (slot: number | null, label: string) => slot === null ? <div aria-hidden className="h-3 [@media(pointer:coarse)]:h-11" /> : (
    <button type="button" onClick={() => move(focusOpForSlot(order, task.id, slot))} disabled={busy}
      aria-label={label}
      className="group relative flex h-3 w-full items-center px-3 focus-visible:outline-none disabled:cursor-wait [@media(pointer:coarse)]:h-11">
      <span className="h-px flex-1 bg-cyan-300/0 transition group-hover:bg-cyan-300/70 group-focus-visible:bg-cyan-300/70 [@media(pointer:coarse)]:bg-white/10" />
      <span className="absolute left-1/2 -translate-x-1/2 rounded-full border border-cyan-300/50 bg-slate-900 px-2 text-caption leading-4 text-cyan-100 opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:border-white/15 [@media(pointer:coarse)]:text-white/55">
        Move here
      </span>
    </button>
  );

  const onCurrentKey = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    move(focusStep(order, task.id, e.key === "ArrowUp" ? -1 : 1));
  };

  const row = (r: AllTasksRow, rank: number, current: boolean) => {
    const bot = r.agentBotId ? bots.find((b) => b.slug === r.agentBotId) : undefined;
    return (
      <div key={r.id}
        tabIndex={current ? 0 : undefined}
        onKeyDown={current ? onCurrentKey : undefined}
        aria-current={current ? "true" : undefined}
        aria-label={current ? `${r.shortId}, place ${rank}. Alt+Up or Alt+Down to move.` : undefined}
        className={`flex min-h-10 items-center gap-2 rounded-lg px-2.5 py-1.5 ${current ? "bg-cyan-400/10 ring-1 ring-cyan-300/40 focus-visible:outline-none focus-visible:ring-2" : ""}`}>
        <span className={`w-5 shrink-0 text-right text-caption tabular-nums ${current ? "text-cyan-100" : "text-white/40"}`}>{rank}</span>
        <span role="img" aria-label={taskStatusLabel(r.status)} title={taskStatusLabel(r.status)} className="flex shrink-0"><TaskStatusIcon status={r.status} size={12} /></span>
        <TaskTag shortId={r.shortId} />
        {current ? (
          <span className="line-clamp-2 min-w-0 flex-1 break-words text-label leading-snug text-white/90">{r.title}</span>
        ) : (
          <button type="button" onClick={() => { onClose(); openTask(r.id); }} title={`Open ${r.shortId}`}
            className="line-clamp-2 min-w-0 flex-1 break-words text-left text-label leading-snug text-white/70 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70">
            {r.title}
          </button>
        )}
        {current && focused && (
          <span className="flex shrink-0">
            <button type="button" aria-label="Move up one" disabled={busy || rank === 1} onClick={() => move(focusStep(order, task.id, -1))}
              className="touch-hit rounded p-1 text-cyan-100/80 hover:bg-white/10 disabled:opacity-30"><ChevronUp className="h-3.5 w-3.5" /></button>
            <button type="button" aria-label="Move down one" disabled={busy || rank === order.length} onClick={() => move(focusStep(order, task.id, 1))}
              className="touch-hit rounded p-1 text-cyan-100/80 hover:bg-white/10 disabled:opacity-30"><ChevronDown className="h-3.5 w-3.5" /></button>
          </span>
        )}
        {bot ? (
          <span role="img" aria-label={`Owner: ${bot.name}`} title={`${taskStatusLabel(r.status)} · ${bot.name}`} className="shrink-0"><BotAvatar avatar={bot.avatar} avatarRender={bot.avatar_render} palette={getPalette(colorMap, bot.color)} size="xs" /></span>
        ) : <span className="w-5 shrink-0" />}
      </div>
    );
  };

  const last = entries.length ? byId.get(entries[entries.length - 1].id) : undefined;
  return (
    <div className="p-2 text-body">
      <div className="flex items-center gap-2 px-2.5 pb-2 pt-1">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-white/90">Focus order</p>
          <p className="text-caption text-white/55">
            {focused ? `${task.shortId} is #${order.indexOf(task.id) + 1} of ${order.length}. Pick a gap to move it.` : `Pick where ${task.shortId} goes.`}
          </p>
        </div>
        {(busy || grid.isFetching) && <Loader2 className="h-3.5 w-3.5 animate-spin text-white/50" aria-label="Updating" />}
        <button type="button" onClick={onClose} aria-label="Close" className="touch-hit rounded p-1 text-white/50 hover:bg-white/10 hover:text-white/90"><X className="h-4 w-4" /></button>
      </div>

      {error && <p role="alert" className="mx-2.5 mb-2 rounded-md border border-rose-400/30 bg-rose-500/10 px-2 py-1 text-caption text-rose-200">Couldn’t change focus: {error}</p>}

      {grid.isPending ? (
        <ul aria-label="Loading focus order" className="space-y-1.5 px-1">
          {[0, 1, 2].map((i) => <li key={i} className="h-8 animate-pulse rounded-lg bg-white/[0.05]" />)}
        </ul>
      ) : grid.error ? (
        <div role="alert" className="mx-2.5 flex items-center gap-2 text-caption text-rose-200">
          Focus order unavailable.
          <button type="button" onClick={() => void grid.refetch()} className="underline">Retry</button>
        </div>
      ) : (
        <div role="list" aria-label="Focus order">
          {entries.length === 0 && <p className="px-2.5 py-3 text-label text-white/55">Nothing is in focus yet.</p>}
          {entries.map((e, i) => {
            const r = byId.get(e.id);
            if (!r) return null;
            return (
              <div role="listitem" key={e.id}>
                {gap(e.slotBefore, `Move ${task.shortId} above ${r.shortId}`)}
                {row(r, i + 1, e.current)}
              </div>
            );
          })}
          {gap(slotAfterLast, last ? `Move ${task.shortId} below ${last.shortId}` : `Focus ${task.shortId}`)}
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-white/10 px-2.5 pt-2">
        <FooterButton disabled={busy || order[0] === task.id} onClick={() => move({ on: true, placement: "top" })} icon={<ArrowUpToLine className="h-3.5 w-3.5" />}>Top</FooterButton>
        <FooterButton disabled={busy || (focused && order[order.length - 1] === task.id)} onClick={() => move({ on: true, placement: "bottom" })} icon={<ArrowDownToLine className="h-3.5 w-3.5" />}>Bottom</FooterButton>
        <span className="flex-1" />
        {focused && <FooterButton disabled={busy} onClick={() => move({ on: false })}>Unfocus</FooterButton>}
      </div>
    </div>
  );
}

function FooterButton({ children, icon, ...rest }: { children: string; icon?: React.ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" {...rest}
      className="touch-hit inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-caption text-white/75 transition hover:border-white/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40">
      {icon}{children}
    </button>
  );
}
