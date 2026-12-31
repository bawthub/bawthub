"use client";

/**
 * Pieces shared by the TASK-1556 renderers: the parse-or-fallback wrapper,
 * bot chips by slug, task identity, times and message rows.
 */

import React from "react";
import { ArrowUpRight, Loader2 } from "lucide-react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { BotChip } from "@/lib/bots/BotChip";
import { formatMessageTimestamp } from "../chatTimestamps";
import { extractTaskInfo } from "../taskResult";
import { useRelayParty } from "../../notifications/InterBotRelay";
import { RecordParty, useOpenRecord } from "../RecallEvidence";
import { TaskStatusBadge, TaskTag } from "@/app/tasks/TaskTag";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { TASK_STATUSES, type TaskStatus } from "@/lib/taskStatuses";
import { ToolBodyFooter, ToolNotes, ToolResultFrame, useParsedToolResult } from "./ToolResultParts";
import type { MessageRow } from "./messageResults";
import { cappedChars } from "./parse";
import { ToolResponse } from "./ToolRequestResponse";
import { useShowAll } from "../toolFullView";

export const ACTION =
  "inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-caption font-medium text-white/60 hover:bg-white/[0.06] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60";
/** Status pill and its tones. */
export const PILL = "shrink-0 rounded border px-1.5 py-0.5 text-caption font-semibold";
export const GOOD = "border-emerald-400/30 bg-emerald-500/10 text-emerald-200";
export const BAD = "border-rose-400/35 bg-rose-500/12 text-rose-200";
export const WAIT = "border-slate-300/25 bg-slate-400/10 text-slate-200";
export const LABEL = "text-caption font-medium uppercase tracking-widest text-white/50";
export const TEXT = "text-tool leading-[1.45] text-white/85 break-words [overflow-wrap:anywhere]";

/**
 * Parse the call's result and render it, or hand back the generic body.
 * Readable content leads; notes follow in one muted line; Raw is last.
 */
/** The tool loop's result cap cut this result; say so under what was read. */
function cutNote(raw: unknown): string[] {
  const dropped = cappedChars(raw);
  return dropped ? [`Cut short: the last ${dropped.toLocaleString()} characters were not sent to the bot.`] : [];
}

export function ParsedResultBody<T>({ call, expanded, fallback, parse, notes, labelExtra, children }: {
  call: ToolActivityCall;
  expanded: boolean;
  fallback: React.ReactNode;
  parse: (raw: unknown) => T | null;
  notes?: (value: T) => string[];
  /** Shown on the Response caption row; gets the raw result too, for its provenance. */
  labelExtra?: (value: T, raw: unknown) => React.ReactNode;
  children: (value: T) => React.ReactNode;
}) {
  const { value, loading, completed, raw } = useParsedToolResult(call, parse);
  if (completed && value !== null) {
    return (
      <ToolResultFrame requestCall={expanded ? call : undefined}>
        <ToolResponse call={call} labelExtra={labelExtra?.(value, raw)}>
          <div className="min-w-0 space-y-2 overflow-y-auto scrollbar-hide" style={expanded ? undefined : { maxHeight: "30vh" }}>
            {children(value)}
          </div>
        </ToolResponse>
        <ToolNotes notes={[...cutNote(raw), ...(notes?.(value) ?? [])]} />
        <ToolBodyFooter args={call.arguments} result={raw} expanded={expanded} />
      </ToolResultFrame>
    );
  }
  if (completed && loading) {
    return (
      <ToolResultFrame requestCall={expanded ? call : undefined}>
        <ToolResponse call={call}>
          <p aria-busy="true" className="flex items-center gap-1.5 text-caption text-white/60">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Loading the complete result…
          </p>
        </ToolResponse>
        <ToolBodyFooter args={call.arguments} raw={false} />
      </ToolResultFrame>
    );
  }
  return <>{fallback}</>;
}

/** A bot by slug, in its own colours. */
export function BotSlug({ slug }: { slug: string }) {
  const party = useRelayParty(slug);
  return (
    <BotChip name={party.name} palette={party.palette} avatar={party.bot?.avatar}
      avatarRender={party.bot?.avatar_render} size="xs" variant="plain" uppercase={false} />
  );
}

const STATUS_SET: ReadonlySet<string> = new Set(TASK_STATUSES);

export function TaskStatusOf({ status }: { status?: string }) {
  if (!status) return null;
  const upper = status.toUpperCase();
  if (STATUS_SET.has(upper)) return <TaskStatusBadge status={upper as TaskStatus} />;
  return <span className="line-clamp-2 max-w-full break-words rounded-full border border-white/10 bg-white/5 px-1.5 text-caption text-white/60 [overflow-wrap:anywhere]">{status}</span>;
}

/** TaskTag that opens the task; status kept as its own badge after it. */
export function TaskIdentity({ shortId, status }: { shortId: string; status?: string }) {
  return (
    <>
      <button type="button" aria-label={`Open ${shortId}`} className="shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60"
        onClick={(event) => { event.stopPropagation(); useTaskModalStore.getState().openTask(shortId); }}>
        <TaskTag shortId={shortId} />
      </button>
      <TaskStatusOf status={status} />
    </>
  );
}

/** Keep the navigation chip even when only the identity fits in a stored preview. */
export function TaskResultFallback({ call, children }: { call: ToolActivityCall; children: React.ReactNode }) {
  const task = call.status === "completed" && !call.error ? extractTaskInfo(call.result) : null;
  if (!task || !/^TASK-\d+$/.test(task.shortId)) return <>{children}</>;
  return (
    <div className="min-w-0 space-y-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-1">
        <TaskIdentity shortId={task.shortId} status={task.status} />
        {task.title && <span className={TEXT}>{task.title}</span>}
      </div>
      {children}
    </div>
  );
}

/** `text` replaces the short stamp, for a time still to come. */
export function When({ at, text }: { at?: string; text?: string }) {
  const stamp = formatMessageTimestamp(at);
  if (!at || !stamp) return null;
  return <time dateTime={at} title={stamp.full} className="shrink-0 tabular-nums text-white/45">{text ?? stamp.short}</time>;
}

/** One message: who, where, when, the text and a way to open it. */
/** Opened message text stops at an excerpt; the rest is one click away (TASK-3605). */
const MESSAGE_EXCERPT = 600;

function MessageText({ text, more, expanded }: { text: string; more: boolean; expanded: boolean }) {
  const { all, fixed, toggle } = useShowAll();
  const long = expanded && text.length > MESSAGE_EXCERPT;
  const shown = long && !all ? `${text.slice(0, MESSAGE_EXCERPT).trimEnd()}…` : text;
  return (
    <>
      <p className={`${TEXT} whitespace-pre-wrap ${expanded ? "" : "line-clamp-3"}`}>
        {shown}{more && !(long && !all) && <span className="text-white/40">…</span>}
      </p>
      {long && !fixed && (
        <button type="button" className="text-caption text-cyan-200/80 hover:text-cyan-100"
          onClick={(event) => { event.stopPropagation(); toggle(); }}>
          {all ? "Show less" : `Show all (${text.length.toLocaleString()} characters)`}
        </button>
      )}
    </>
  );
}

export function MessageLine({ row, expanded, highlight = false }: { row: MessageRow; expanded: boolean; highlight?: boolean }) {
  const open = useOpenRecord("messages", row.id, row.bot, row.session);
  return (
    <li data-message-id={row.id}
      className={`min-w-0 space-y-0.5 rounded px-1.5 py-1 ${highlight ? "bg-white/[0.05]" : ""}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption">
        <RecordParty speaker={row.speaker} sourceBot={row.bot} />
        <When at={row.at} />
        {row.hits != null && row.hits > 1 && <span className="text-white/40">{row.hits} hits</span>}
        {open && row.speaker !== "dream" && (
          <button type="button" className={`${ACTION} ml-auto`} aria-label="Open message in chat"
            onClick={(event) => { event.stopPropagation(); open(); }}>
            Open <ArrowUpRight className="h-3 w-3" aria-hidden />
          </button>
        )}
      </div>
      {row.text && <MessageText text={row.text} more={!!row.more} expanded={expanded} />}
    </li>
  );
}
