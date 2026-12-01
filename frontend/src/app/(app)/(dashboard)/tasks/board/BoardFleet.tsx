"use client";

// Agent fleet strip above the board: each agent bot as the shared BotBadge,
// with confirmed turn activity and a separate count of the open tasks it
// owns within the board's search, filters and time filter
// (boardModel openTasksByBot). It is the board's agent filter (the URL ?bot=):
// click a bot to show only its tasks, click it again to show everyone's.
// One row at every width; it scrolls sideways when the bots don't fit.
// Like the bot bar (TASK-1540): each avatar shows the bot→bot message pulse,
// and right-click, or press-and-hold on touch, opens the bar's action card.
// The hold is the rail's gesture (longPress.ts): moving the finger 8px pans
// the strip instead, and the click after a hold doesn't toggle the filter.
// TASK-1754: beside each bot, the task its running turn is on (or, dimmed,
// its last turn's), resolved server-side from the turn's own records
// (useFleetTasks); tapping it opens the task.

import { useCallback } from "react";
import { requestBotActions } from "@/app/(app)/botActionsRequest";
import { useLongPress } from "@/app/(app)/longPress";
import { BotBadge } from "@/app/chat/BotBadge";
import { BotRelayPulse } from "@/app/notifications/BotRelayPulse";
import { getPalette, type BotColorMap, type BotColorPalette } from "@/lib/botColorUtils";
import type { BotSlug } from "@/lib/botSlug";
import type { BotRecord } from "@/lib/useBots";
import { TaskTag } from "@/app/tasks/TaskTag";
import type { FleetBotTask } from "./useFleetTasks";

const SOURCE_LABEL: Record<FleetBotTask["source"], string> = {
  association: "linked",
  delivery: "delivery",
  mutation: "edited",
  active_assignment: "turn-start assignment",
};

export function BoardFleet({
  bots,
  colorMap,
  assigned,
  selected,
  onSelect,
  executing,
  activityLoading = false,
  tasks = {},
  onOpenTask,
}: {
  /** Agent bots only. */
  bots: readonly BotRecord[];
  colorMap: BotColorMap;
  /** Open tasks owned on the filtered board, per bot slug. */
  assigned: ReadonlyMap<string, number>;
  /** Slug the board is filtered to, or null for every agent. */
  selected: string | null;
  /** Filter to this slug, or null to clear the filter. */
  onSelect: (slug: string | null) => void;
  /** Null when live activity is unknown, not when everyone is idle. */
  executing: readonly string[] | null;
  activityLoading?: boolean;
  /** Per bot slug: the task its running or last turn is on (TASK-1754). */
  tasks?: Readonly<Record<string, FleetBotTask>>;
  onOpenTask?: (taskId: string) => void;
}) {
  if (bots.length === 0) return null;
  const active = new Set(executing ?? []);
  const count = bots.filter((bot) => active.has(bot.slug)).length;
  const ordered = [...bots].sort(
    (a, b) =>
      Number(active.has(b.slug)) - Number(active.has(a.slug))
      || (assigned.get(b.slug) ?? 0) - (assigned.get(a.slug) ?? 0)
      || a.name.localeCompare(b.name),
  );

  return (
    <div>
      <p className="pb-1 text-caption font-medium text-white/75">
        Fleet · {activityLoading ? "Checking activity…" : executing === null ? "Activity unavailable" : `${count} executing`}
      </p>
      <ul aria-label="Agent fleet, filter by owner" className="flex shrink-0 gap-1 overflow-x-auto overscroll-x-contain pb-1 scrollbar-hide touch-pan-x">
        {ordered.map((bot) => (
          <li key={bot.slug} className="shrink-0">
            <FleetCard
              bot={bot}
              palette={getPalette(colorMap, bot.color)}
              working={executing === null ? null : active.has(bot.slug)}
              count={assigned.get(bot.slug) ?? 0}
              on={selected === bot.slug}
              dimmed={selected !== null && selected !== bot.slug}
              onSelect={onSelect}
              current={tasks[bot.slug]}
              onOpenTask={onOpenTask}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function FleetCard({
  bot,
  palette,
  working,
  count,
  on,
  dimmed,
  onSelect,
  current,
  onOpenTask,
}: {
  bot: BotRecord;
  palette: BotColorPalette;
  working: boolean | null;
  count: number;
  on: boolean;
  dimmed: boolean;
  onSelect: (slug: string | null) => void;
  current?: FleetBotTask;
  onOpenTask?: (taskId: string) => void;
}) {
  const slug = bot.slug as BotSlug;
  const openActions = useCallback((el: HTMLElement) => requestBotActions(slug, el), [slug]);
  const hold = useLongPress(openActions);

  // Running turn's task in full; the last turn's dimmed, so a quiet bot
  // still says what it was on without reading as busy.
  const showTask = current && (working || !current.running) ? current : undefined;
  return (
    <div
      className={`flex items-center rounded-xl border border-white/[0.06] bg-white/[0.02] ${
        dimmed ? "opacity-50 hover:opacity-100" : ""
      }`}
    >
      <button
        type="button"
        aria-pressed={on}
        title={`${on ? "Show every agent's tasks" : `Show tasks owned by ${bot.name}`} · right-click or hold for actions`}
        onPointerDown={(e) => hold.down(e)}
        onPointerMove={(e) => hold.move(e)}
        onPointerUp={(e) => hold.up(e)}
        onPointerCancel={() => hold.cancel()}
        onClick={() => {
          // The browser's click after a hold isn't a tap: the card is open.
          if (hold.consumeClick()) return;
          onSelect(on ? null : bot.slug);
        }}
        onContextMenu={(e) => {
          // A touch hold is the gesture's (Android also fires contextmenu for
          // it); opening here too would race it. Keep the native menu silent.
          if (hold.active || hold.fired) {
            e.preventDefault();
            return;
          }
          // No bot list mounted to open the card: keep the native menu.
          if (requestBotActions(slug, e.currentTarget)) e.preventDefault();
        }}
        style={{ WebkitTouchCallout: "none" }}
        className={`flex min-h-11 select-none items-center gap-2 rounded-xl py-1.5 pl-1.5 pr-3 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
          on ? "bg-[var(--surface-3)]" : "hover:bg-white/[0.05]"
        }`}
      >
        <BotBadge
          name={bot.name}
          avatar={bot.avatar}
          avatarRender={bot.avatar_render}
          palette={palette}
          size="inline"
          status={working === null ? undefined : working ? "working" : "idle"}
          avatarAdornment={<BotRelayPulse slug={bot.slug} />}
        />
        {count > 0 && (
          <span
            className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white/[0.08] px-1.5 text-caption font-semibold tabular-nums text-white/80"
            title={`${count} open task${count === 1 ? "" : "s"} owned on this board`}
          >
            {count} owned
          </span>
        )}
      </button>
      {showTask && (
        <button
          type="button"
          onClick={() => onOpenTask?.(showTask.task.id)}
          title={`${showTask.running ? "Working on" : "Last worked on"} ${showTask.task.shortId}: ${showTask.task.title} (${SOURCE_LABEL[showTask.source]})`}
          aria-label={`Open ${showTask.task.shortId}: ${showTask.task.title}, ${showTask.running ? "working on now" : "last worked on"}`}
          className={`-ml-1 mr-1 flex min-h-11 max-w-[14rem] items-center gap-1.5 rounded-lg px-2 text-left transition hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
            showTask.running ? "" : "opacity-55"
          }`}
        >
          <TaskTag shortId={showTask.task.shortId} />
          <span className="truncate text-caption text-white/75">{showTask.task.title}</span>
        </button>
      )}
    </div>
  );
}
