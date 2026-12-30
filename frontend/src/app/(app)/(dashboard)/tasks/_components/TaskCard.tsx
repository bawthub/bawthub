"use client";

// The task card, shared by the relay timeline (TimelineEntry) and the board.
// One frame, header, step progress and meta footer, so a change to how a task
// card looks lands in one place. Callers compose the parts and add their own
// body (question forms, review panel, dispatch) between them.

import type { ComponentType, ReactNode, SyntheticEvent } from "react";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { BotChip } from "@/lib/bots/BotChip";
import { requestBotActions } from "@/app/(app)/botActionsRequest";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import type { BotSlug } from "@/lib/botSlug";
import { accentStyle, type getPalette } from "@/lib/botColorUtils";
import type { TaskStatus } from "@/app/tasks/api";
import { STATUS_META } from "@/app/tasks/taskStatus";
import { ageLabel, fullTimestamp } from "./useTimelineData";

type Palette = ReturnType<typeof getPalette> | null;

// ── Card ring + shadow tokens ──
// Default cards use a faint white ring; a card whose bot is WAITING on the user
// (pending question) gets a yellow outline + soft amber glow. A naturally-done
// turn with no follow-up keeps the default.
export const DEFAULT_RING = "ring-white/[0.06] hover:ring-white/15";
export const WAITING_RING = "ring-amber-400/60 hover:ring-amber-300/80";
// Outer emboss: the CARD itself must read as the raised top layer sitting
// above the page. Layers, from outside in:
//   • wide soft drop shadow — detaches the card from the dark page background
//   • tight contact shadow — sells the "just above the surface" feel
//   • dark hairline ring — crisp silhouette so the card doesn't dissolve
//   • bright top + faint left inset highlight — top-left light source bevel
//   • dark bottom inset lip — the visible "underside" of the raised edge
// Together these make the card clearly protrude; the inner response well is
// intentionally subordinate so the outer emboss stays the dominant depth cue.
export const CARD_SHADOW =
  "0 14px 34px -8px rgba(0,0,0,0.7), 0 4px 12px rgba(0,0,0,0.42), 0 0 0 1px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.22), inset 1px 0 0 rgba(255,255,255,0.06), inset 0 -1px 0 rgba(0,0,0,0.35)";
export const WAITING_SHADOW =
  "0 14px 34px -8px rgba(0,0,0,0.7), 0 4px 12px rgba(0,0,0,0.42), 0 0 0 1px rgba(245,158,11,0.4), 0 0 22px rgba(245,158,11,0.18), inset 0 1px 0 rgba(255,255,255,0.22), inset 1px 0 0 rgba(255,255,255,0.06), inset 0 -1px 0 rgba(0,0,0,0.35)";

/**
 * Outer card: rounded glass panel with the emboss shadow. Pass `onOpen` to
 * make the whole card one open target (board); cards with their own inline
 * controls (relay) pass `onOpen` to the header instead.
 *
 * With `onOpen` the frame itself is not a control, so controls inside it (the
 * header's bot chip) are never nested in one. A pointer click anywhere on the
 * card opens it; keyboard and assistive tech use a visually hidden open
 * button, a sibling of those controls. Its focus draws an outline on the
 * frame (the inline emboss box-shadow would hide a ring). A pointer click
 * never focuses that button, so no outline is left behind after one.
 */
export function TaskCardFrame({
  waiting = false,
  onOpen,
  ariaLabel,
  className = "",
  children,
}: {
  waiting?: boolean;
  onOpen?: () => void;
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      onClick={onOpen}
      className={`group relative rounded-xl transition-all overflow-hidden ring-1 ring-inset backdrop-blur-sm hover:brightness-[1.15] ${waiting ? WAITING_RING : DEFAULT_RING} ${onOpen ? "cursor-pointer has-[>button:focus-visible]:outline-solid has-[>button:focus-visible]:outline-2 has-[>button:focus-visible]:outline-offset-2 has-[>button:focus-visible]:outline-white/60" : ""} ${className}`}
      style={{
        background: "rgba(15, 20, 35, 0.45)",
        boxShadow: waiting ? WAITING_SHADOW : CARD_SHADOW,
      }}
    >
      {onOpen && (
        <button
          type="button"
          aria-label={ariaLabel}
          onClick={(e) => {
            e.stopPropagation(); // the frame would open it a second time
            onOpen();
          }}
          className="sr-only"
        />
      )}
      {children}
    </div>
  );
}

/**
 * TASK-2115: the status chip in a card's footer, next to priority. One line:
 * WAITING reads "Waiting · restart · 2d", with the release condition as its
 * tooltip; every other status shows its label.
 */
export function TaskCardStatusChip({
  status,
  waitingOn,
  waitingReason,
  waitingSince,
  now,
}: {
  status: TaskStatus;
  waitingOn?: string | null;
  waitingReason?: string | null;
  waitingSince?: string | null;
  now: number;
}) {
  const meta = STATUS_META[status];
  if (!meta) return null;
  const Icon = meta.icon;
  const since = waitingSince ? Date.parse(waitingSince) : 0;
  const parts = status === "WAITING"
    ? [meta.label, waitingOn ? waitingOn.toLowerCase() : null, since ? ageLabel(since, now) : null].filter(Boolean)
    : [meta.label];
  const text = parts.join(" · ");
  return (
    <span
      title={status === "WAITING" && waitingReason ? `Waiting on: ${waitingReason}` : meta.label}
      aria-label={`Status: ${text}`}
      className={`inline-flex min-w-0 shrink items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider ${meta.badge}`}
    >
      <Icon className={`h-2.5 w-2.5 shrink-0 ${meta.spin ? "animate-spin" : ""}`} aria-hidden />
      <span className="truncate">{text}</span>
    </span>
  );
}

/** Status pill tinted from an "r g b" triple (the relay's kind colors). */
export function TaskCardRgbBadge({
  rgb,
  label,
  icon: Icon,
}: {
  rgb: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
}) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider"
      style={{
        color: `rgb(${rgb})`,
        background: `rgba(${rgb.replace(/ /g, ",")}, 0.12)`,
      }}
    >
      <Icon className="h-2.5 w-2.5" />
      {label}
    </span>
  );
}

/**
 * Header: an identity row (TASK-ID, status badge, bot, age) above the title.
 * Clicking (or Enter/Space) calls `onOpen` when given.
 */
export function TaskCardHeader({
  shortId,
  title,
  palette,
  badge,
  bot,
  timestamp,
  now,
  onOpen,
  onTaskReference,
}: {
  shortId?: string;
  /** Markdown title (task references inside it are clickable). Omit it when the
   *  card's body leads with its own. */
  title?: string;
  palette: Palette;
  badge: ReactNode;
  /** With a `slug`, the bot chip opens that bot's chat (see TaskCardBotLink). */
  bot?: { name: string; avatar?: string | null; slug?: string } | null;
  /** Epoch ms. */
  timestamp?: number | null;
  now: number;
  onOpen?: () => void;
  onTaskReference?: (shortId: string) => void;
}) {
  return (
    <div
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={onOpen}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && onOpen) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`flex w-full items-center gap-3 px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/30 ${
        onOpen ? "cursor-pointer" : ""
      }`}
    >
      <div className="min-w-0 flex-1">
        {/* Identity row: TASK-ID, status, bot and age. Kept apart from the
            title so the two never compete for one line; exact wall-clock
            stays in the hover tooltip (TASK-464 review). In a narrow card
            the row wraps, so the age is never cut off. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          {shortId && (
            <span
              className="shrink-0 font-mono text-label font-bold leading-none tracking-tight"
              style={accentStyle(palette)}
              title={shortId}
            >
              {shortId}
            </span>
          )}
          {badge}
          {bot && (bot.slug
            ? <TaskCardBotLink slug={bot.slug} name={bot.name} avatar={bot.avatar} palette={palette} />
            : <BotChip name={bot.name} palette={palette} avatar={bot.avatar ?? undefined} size="xs" />)}
          {timestamp ? (
            <span
              className="ml-auto shrink-0 font-mono text-caption tabular-nums text-white/60"
              title={fullTimestamp(timestamp)}
            >
              {ageLabel(timestamp, now)} ago
            </span>
          ) : null}
        </div>
        {/* Title: the card's lead, full width, up to three lines. */}
        {title !== undefined && (
          <div className="mt-1.5 min-w-0" title={title}>
            <CoreMarkdown
              content={title || "—"}
              onTaskReference={onTaskReference}
              className="markdown-body chat-markdown chat-compact line-clamp-3 break-words text-reading font-semibold leading-snug text-white/90 [&_p]:m-0"
            />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The header's bot chip as its own control: click opens the bot's chat,
 * right-click opens the bot bar's action card (quick reply, open chat, tasks)
 * anchored here, the same request Home's bot tiles make. It sits inside a card
 * that opens on click and drags on press, so it keeps its clicks, presses and
 * keys to itself.
 */
function TaskCardBotLink({
  slug,
  name,
  avatar,
  palette,
}: {
  slug: string;
  name: string;
  avatar?: string | null;
  palette: Palette;
}) {
  const navigateToBot = useNavigateToBot();
  const stop = (e: SyntheticEvent) => e.stopPropagation();
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        navigateToBot(slug as BotSlug, { surface: "chat" });
      }}
      onContextMenu={(e) => {
        e.stopPropagation();
        // No bot list mounted to open the card: keep the native menu.
        if (requestBotActions(slug as BotSlug, e.currentTarget)) e.preventDefault();
      }}
      onMouseDown={stop}
      onTouchStart={stop}
      onKeyDown={stop}
      title={`Open chat with ${name} · right-click for quick reply`}
      aria-label={`Open chat with ${name}`}
      className="shrink-0 rounded-md outline-none transition-[filter] hover:brightness-125 focus-visible:ring-2 focus-visible:ring-white/50"
    >
      <BotChip name={name} palette={palette} avatar={avatar ?? undefined} size="xs" />
    </button>
  );
}

export interface TaskStepRow {
  id: string;
  title: string;
  status: string;
}

/**
 * Step progress: bar + done/total (+ failed/running counts) and, when the
 * step rows are known, a compact step list. Counts-only callers (the grid
 * payload has no step rows) get just the bar.
 */
export function TaskStepProgress({
  done,
  total,
  failed = 0,
  running = 0,
  steps,
}: {
  done: number;
  total: number;
  failed?: number;
  running?: number;
  steps?: TaskStepRow[];
}) {
  if (total <= 0) return null;
  const pct = (done / total) * 100;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <div className="flex-1 h-1 rounded-full bg-white/[0.06] overflow-hidden">
          {pct > 0 && (
            <div
              className="h-full rounded-full bg-emerald-400/60 transition-all"
              style={{ width: `${pct}%` }}
            />
          )}
        </div>
        <span className="font-mono text-caption tabular-nums text-white/60">
          {done}/{total}
          {failed > 0 && <span className="text-rose-300 ml-1">{failed} failed</span>}
          {running > 0 && <span className="text-amber-300 ml-1">{running} running</span>}
        </span>
      </div>
      {steps && steps.length > 0 && (
        <div className="flex flex-col gap-0.5">
          {steps.map((step) => {
            const statusColor =
              step.status === "COMPLETED" ? "text-emerald-400/80" :
              step.status === "FAILED" ? "text-rose-400/85" :
              step.status === "RUNNING" ? "text-amber-400/85" :
              step.status === "SKIPPED" ? "text-white/35" :
              "text-white/45";
            const statusIcon =
              step.status === "COMPLETED" ? "✓" :
              step.status === "FAILED" ? "✗" :
              step.status === "RUNNING" ? "▸" :
              step.status === "SKIPPED" ? "–" :
              "○";
            return (
              <div key={step.id} className="flex items-baseline gap-1.5 min-w-0">
                <span className={`shrink-0 text-caption font-mono ${statusColor}`}>
                  {statusIcon}
                </span>
                <span className={`text-caption truncate ${
                  step.status === "COMPLETED" || step.status === "SKIPPED" ? "text-white/45" : "text-white/70"
                }`}>
                  {step.title}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Detail body: description, step progress and the bot's response line. */
export function TaskCardDetail({
  description,
  response,
  children,
}: {
  description?: string | null;
  response?: string | null;
  /** Step progress (or anything else) between description and response. */
  children?: ReactNode;
}) {
  if (!description && !response && !children) return null;
  return (
    <div className="border-t border-white/[0.06] px-4 py-2.5 space-y-2">
      {description && (
        <p className="text-label leading-relaxed text-white/55 line-clamp-3">
          {description}
        </p>
      )}
      {children}
      {response && (
        <p className="text-caption leading-relaxed text-white/40 line-clamp-2 italic border-l-2 border-white/[0.08] pl-2">
          {response}
        </p>
      )}
    </div>
  );
}

const showsPriority = (priority?: string | null) => !!priority && priority !== "NONE";

/**
 * Whether TaskCardMeta has anything to show besides caller actions. Callers
 * that wrap the meta row (a divider, a footer) gate the wrapper on this plus
 * their own actions, so an empty footer never leaves a bare divider.
 */
export function hasTaskCardMeta(
  priority?: string | null,
  project?: { name: string; color: string } | null,
) {
  return showsPriority(priority) || !!project;
}

/** Footer meta row: priority and project, with a trailing slot for actions. */
export function TaskCardMeta({
  priority,
  project,
  status,
  owner,
  children,
}: {
  priority?: string | null;
  project?: { name: string; color: string } | null;
  /** TASK-2115: the status chip, shown after priority. */
  status?: ReactNode;
  /** TASK-4685: who checks the work, after the status; the row may wrap to fit it. */
  owner?: ReactNode;
  children?: ReactNode;
}) {
  const showPriority = showsPriority(priority);
  if (!hasTaskCardMeta(priority, project) && !children && !status) return null;
  return (
    <div className={`flex min-w-0 items-center gap-2 px-4 py-2 ${owner ? "flex-wrap" : ""}`}>
      {showPriority && (
        <span className="shrink-0 rounded border border-white/15 px-1.5 py-0.5 font-mono uppercase tracking-wider text-caption text-white/65">
          {priority}
        </span>
      )}
      {status}
      {owner}
      {project && (
        <span
          className="min-w-0 max-w-full truncate rounded-full border px-2 py-0.5 text-caption"
          style={{
            borderColor: `${project.color}40`,
            color: project.color,
          }}
        >
          {project.name}
        </span>
      )}
      <div className="flex-1" />
      {children}
    </div>
  );
}
