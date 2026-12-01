"use client";

/**
 * Readable bodies for the task tools (TASK-1556): tasks_board, tasks_list,
 * tasks_search_semantic, tasks_get and tasks_get_context.
 */

import React from "react";
import type { ToolResultBodyProps } from "./registry";
import { BotSlug, LABEL, ParsedResultBody, TaskIdentity, TaskResultFallback, TaskStatusOf, TEXT } from "./ResultBodyParts";
import {
  parseTaskBoard,
  parseTaskContext,
  parseTaskDetail,
  parseTaskList,
  type BoardView,
  type TaskContextDoc,
  type TaskDetail,
  type TaskListView,
  type TaskRow,
} from "./taskResults";
import { humanize, plural } from "./parse";
import { ResultPage } from "./ResultPage";

function TaskLine({ task, expanded = false }: { task: TaskRow; expanded?: boolean }) {
  return (
    <li className="min-w-0 space-y-0.5 border-b border-white/[0.06] py-1" data-task-row={task.shortId}>
      <div className="flex min-w-0 items-start gap-1.5">
        <TaskIdentity shortId={task.shortId} />
        <span className={`${TEXT} min-w-0 flex-1 ${expanded ? "" : "line-clamp-2"}`} title={task.title}>{task.title}</span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <TaskStatusOf status={task.status} />
        {task.bot && <BotSlug slug={task.bot} />}
        {task.waitingOn && <span className="text-caption text-sky-200/80">On {humanize(task.waitingOn)}</span>}
      </div>
      {(task.blockedReason || task.waitingReason) && (
        <p className={`text-caption text-amber-100/80 break-words [overflow-wrap:anywhere] ${expanded ? "" : "line-clamp-2"}`}>
          {task.blockedReason ? `Blocked: ${task.blockedReason}` : task.waitingReason}
        </p>
      )}
    </li>
  );
}

function TaskLines({ tasks }: { tasks: TaskRow[] }) {
  if (tasks.length === 0) return <p className="text-caption text-white/50">No tasks.</p>;
  return <ul className="min-w-0">{tasks.map((task) => <TaskLine key={task.shortId} task={task} />)}</ul>;
}

export function TaskBoardView({ board, expanded = false }: { board: BoardView; expanded?: boolean }) {
  const returned = [...board.lanes.filter(lane => lane.active), ...board.lanes.filter(lane => !lane.active)]
    .flatMap(lane => lane.rows);
  const total = board.lanes.reduce((sum, lane) => sum + lane.shown + lane.older, 0);
  if (total === 0 && returned.length === 0 && board.lanes.every(lane => lane.unrecognized === 0)) {
    return <p className="text-caption text-white/60">The board is empty.</p>;
  }
  return (
    <>
      <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-caption text-white/65" data-board-totals="1">
        {board.lanes.filter(lane => lane.shown + lane.older > 0).map(lane => (
          <span key={lane.id || lane.label}>{lane.label} <strong className="font-medium tabular-nums text-white/90">{lane.shown + lane.older}</strong></span>
        ))}
        <span>{returned.length} returned</span>
      </div>
      {returned.length > 0 ? (
        <ResultPage items={returned}>
          {page => <ul className="grid min-w-0 gap-x-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 26rem), 1fr))" }}>
            {page.map(task => <TaskLine key={task.shortId} task={task} expanded={expanded} />)}
          </ul>}
        </ResultPage>
      ) : <p className="text-caption text-white/65">No task rows returned; lane totals are not empty results.</p>}
      <div className="min-w-0 space-y-0.5 border-t border-white/[0.06] pt-1 text-caption text-white/60" data-board-coverage="1">
        {board.lanes.filter(lane => lane.shown + lane.older > 0 || lane.rows.length > 0 || lane.unrecognized > 0).map(lane => (
          <p key={lane.id || lane.label} data-lane={lane.id} className="break-words [overflow-wrap:anywhere]">
            <span className="font-medium text-white/75">{lane.label}:</span>{" "}
            {lane.rows.length} returned / {lane.shown} {lane.windowed ? "in window" : "in lane"}
            {lane.older > 0 && ` · ${lane.older} older`}
            {lane.rowsOmitted ? " · rows omitted" : lane.shown > lane.rows.length + lane.unrecognized ? " · limited" : ""}
            {lane.unrecognized > 0 && ` · ${lane.unrecognized} unrecognized in Raw`}
          </p>
        ))}
      </div>
    </>
  );
}

export function TaskListResultView({ view }: { view: TaskListView }) {
  return <TaskLines tasks={view.tasks} />;
}

export function TaskDetailView({ task, expanded }: { task: TaskDetail; expanded: boolean }) {
  const done = task.steps.filter((step) => step.status?.toUpperCase() === "COMPLETED").length;
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <TaskIdentity shortId={task.shortId} status={task.status} />
        {task.priority && <span className="text-caption text-white/55">{humanize(task.priority)}</span>}
        {task.bot && <BotSlug slug={task.bot} />}
      </div>
      <p className={`${TEXT} font-medium text-white/90`}>{task.title}</p>
      {task.blockedReason && <p className="text-caption text-amber-100/80">Blocked: {task.blockedReason}</p>}
      {task.description && (
        <p className={`${TEXT} whitespace-pre-wrap text-white/70 ${expanded ? "" : "line-clamp-4"}`}>{task.description}</p>
      )}
      {task.steps.length > 0 && (
        <section className="min-w-0 space-y-0.5">
          <h4 className={LABEL}>Steps · {done}/{task.steps.length} done</h4>
          <ol className="min-w-0 space-y-0.5">
            {task.steps.map((step, index) => (
              <li key={`${index}:${step.title}`} className="flex min-w-0 items-center gap-1.5 text-caption">
                <span className="w-4 shrink-0 text-right tabular-nums text-white/40">{index + 1}</span>
                <span className="min-w-0 flex-1 truncate text-white/75" title={step.title}>{step.title}</span>
                {step.status && <span className="shrink-0 text-caption text-white/45">{humanize(step.status)}</span>}
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

export function TaskContextView({ doc, expanded }: { doc: TaskContextDoc; expanded: boolean }) {
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <TaskIdentity shortId={doc.shortId} />
        <TaskStatusOf status={doc.status} />
        {doc.priority && <span className="text-caption text-white/55">{humanize(doc.priority)}</span>}
        {doc.bot && <BotSlug slug={doc.bot} />}
      </div>
      <p className={`${TEXT} font-medium text-white/90`}>{doc.title}</p>
      <pre className={`min-w-0 whitespace-pre-wrap break-words font-sans text-caption leading-[1.45] text-white/65 [overflow-wrap:anywhere] ${expanded ? "" : "line-clamp-[10]"}`}>
        {doc.markdown.replace(/^#\s+TASK-\d+.*\n?/, "").trim()}
      </pre>
    </>
  );
}

function boardNotes(board: BoardView): string[] {
  return [board.query ? `Filtered by “${board.query}”.` : null,
    board.updated && board.updated !== "all" ? `Windowed lanes: updated in the last ${board.updated}.` : null]
    .filter((note): note is string => !!note);
}

function listNotes(view: TaskListView): string[] {
  if (view.total == null || view.total <= view.tasks.length) return [];
  return [`Showing ${view.tasks.length} of ${plural(view.total, view.semantic ? "match" : "task", view.semantic ? "matches" : "tasks")}.`];
}

function detailNotes(task: TaskDetail): string[] {
  return [
    task.archived ? "Archived." : null,
    task.checkLinks > 0 ? `${plural(task.checkLinks, "check link")} on the task.` : null,
  ].filter((note): note is string => !!note);
}

export function TaskBoardBody(props: ToolResultBodyProps) {
  return <ParsedResultBody {...props} parse={parseTaskBoard} notes={boardNotes}>{(board) => <TaskBoardView board={board} expanded={props.expanded} />}</ParsedResultBody>;
}

export function TaskListBody(props: ToolResultBodyProps) {
  return <ParsedResultBody {...props} parse={parseTaskList} notes={listNotes}>{(view) => <TaskListResultView view={view} />}</ParsedResultBody>;
}

export function TaskDetailBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseTaskDetail} notes={detailNotes}
      fallback={<TaskResultFallback call={props.call}>{props.fallback}</TaskResultFallback>}>
      {(task) => <TaskDetailView task={task} expanded={props.expanded} />}
    </ParsedResultBody>
  );
}

export function TaskContextBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseTaskContext}>
      {(doc) => <TaskContextView doc={doc} expanded={props.expanded} />}
    </ParsedResultBody>
  );
}
