"use client";

/**
 * Readable bodies for the task tools (TASK-1556): tasks_board, tasks_list,
 * tasks_search_semantic, tasks_get and tasks_get_context.
 */

import React from "react";
import type { ToolResultBodyProps } from "./bodyProps";
import { BotSlug, LABEL, ParsedResultBody, TaskIdentity, TaskResultFallback, TaskStatusOf, TEXT, When } from "./ResultBodyParts";
import {
  pageRange,
  parseTaskBoard,
  parseTaskList,
  parseTaskRead,
  type BoardView,
  type TaskContextDoc,
  type TaskDetail,
  type TaskDetailPage,
  type TaskListView,
  type TaskPageContent,
  type TaskRead,
  type TaskRow,
  type TaskStepRow,
} from "./taskResults";
import { humanize, plural, str, toolArgs } from "./parse";
import { ResultPage } from "./ResultPage";
import { ReadableValue } from "./ReadableFields";
import { ReviewRow } from "./TaskReceiptBodies";
import { ViewerThumbs } from "./WebMediaBodies";
import { legacyUploadUrl, uploadUrl } from "./webMediaResults";
import { ResultFold, useToolFullView } from "../toolFullView";

/** One task per line: ID, title (fluid), then status, owner and age at the
 * end. A board row leaves status to its lane heading. */
function TaskLine({ task, expanded = false, showStatus = true }: { task: TaskRow; expanded?: boolean; showStatus?: boolean }) {
  const full = useToolFullView();
  const reason = task.blockedReason ? `Blocked: ${task.blockedReason}` : task.waitingReason;
  return (
    <li className="min-w-0 border-b border-white/[0.06] py-0.5" data-task-row={task.shortId}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <TaskIdentity shortId={task.shortId} />
        <span className={`${TEXT} min-w-0 flex-1 basis-40 ${expanded ? "" : "truncate"}`} title={task.title}>{task.title}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {showStatus && <TaskStatusOf status={task.status} />}
          {task.waitingOn && <span className="text-caption text-sky-200/80">On {humanize(task.waitingOn)}</span>}
          {task.bot && <BotSlug slug={task.bot} />}
          {task.updatedAt && <span className="text-caption"><When at={task.updatedAt} /></span>}
        </span>
      </div>
      {reason && (
        <p className={`text-caption text-amber-100/70 break-words [overflow-wrap:anywhere] ${full ? "" : "line-clamp-1"}`} title={reason}>
          {reason}
        </p>
      )}
    </li>
  );
}

function TaskLines({ tasks }: { tasks: TaskRow[] }) {
  if (tasks.length === 0) return <p className="text-caption text-white/50">No tasks.</p>;
  return <ul className="min-w-0">{tasks.map((task) => <TaskLine key={task.shortId} task={task} />)}</ul>;
}

/** The page's rows under their lane's name, in page order. */
function lanesOf(board: BoardView, page: readonly TaskRow[]): { label: string; tasks: TaskRow[] }[] {
  const laneOf = new Map(board.lanes.flatMap(lane => lane.rows.map(row => [row, lane.label] as const)));
  const groups: { label: string; tasks: TaskRow[] }[] = [];
  for (const task of page) {
    const label = laneOf.get(task) ?? "";
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.tasks.push(task);
    else groups.push({ label, tasks: [task] });
  }
  return groups;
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
          {page => lanesOf(board, page).map(({ label, tasks }) => (
            <section key={label} className="min-w-0">
              <h4 className={LABEL}>{label} <span className="tabular-nums text-white/35">{tasks.length}</span></h4>
              <ul className="min-w-0">
                {tasks.map(task => <TaskLine key={task.shortId} task={task} expanded={expanded} showStatus={false} />)}
              </ul>
            </section>
          ))}
        </ResultPage>
      ) : <p className="text-caption text-white/65">No task rows returned; lane totals are not empty results.</p>}
      {/* TASK-3605: one coverage line; the per-lane breakdown opens on demand. */}
      <ResultFold className="group min-w-0 border-t border-white/[0.06] pt-1 text-caption text-white/60" data-board-coverage="1">
        <summary className="flex min-h-6 cursor-pointer list-none items-center gap-1 hover:text-white/80 [&::-webkit-details-marker]:hidden">
          <span aria-hidden className="transition-transform group-open:rotate-90">›</span>
          {coverageLine(board.lanes)}
        </summary>
        {board.lanes.filter(lane => lane.shown + lane.older > 0 || lane.rows.length > 0 || lane.unrecognized > 0).map(lane => (
          <p key={lane.id || lane.label} data-lane={lane.id} className="break-words [overflow-wrap:anywhere]">
            <span className="font-medium text-white/75">{lane.label}:</span>{" "}
            {lane.rows.length} returned / {lane.shown} {lane.windowed ? "in window" : "in lane"}
            {lane.older > 0 && ` · ${lane.older} older`}
            {lane.rowsOmitted ? " · rows omitted" : lane.shown > lane.rows.length + lane.unrecognized ? " · limited" : ""}
            {lane.unrecognized > 0 && ` · ${lane.unrecognized} unrecognized in Raw`}
          </p>
        ))}
      </ResultFold>
    </>
  );
}

function coverageLine(lanes: readonly { rows: readonly unknown[]; shown: number; older: number; rowsOmitted?: boolean; unrecognized: number }[]): string {
  const returned = lanes.reduce((sum, lane) => sum + lane.rows.length, 0);
  const total = lanes.reduce((sum, lane) => sum + lane.shown + lane.older, 0);
  const partial = lanes.some((lane) => lane.rowsOmitted || lane.older > 0 || lane.shown > lane.rows.length + lane.unrecognized);
  return partial ? `Partial: ${returned} of ${total} tasks returned` : `All ${returned} tasks returned`;
}

export function TaskListResultView({ view }: { view: TaskListView }) {
  return <TaskLines tasks={view.tasks} />;
}

/** Steps with their number, title, type and status; output under each when present. */
function TaskSteps({ steps, expanded }: { steps: TaskStepRow[]; expanded: boolean }) {
  return (
    <ol className="min-w-0 space-y-0.5">
      {steps.map((step, index) => (
        <li key={`${step.index ?? index}:${step.title}`} className="min-w-0 text-caption" data-task-step={step.index ?? index}>
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="w-4 shrink-0 text-right tabular-nums text-white/40">{(step.index ?? index) + 1}</span>
            <span className={`min-w-0 flex-1 text-white/75 ${expanded ? "break-words [overflow-wrap:anywhere]" : "truncate"}`} title={step.title}>{step.title}</span>
            {step.type && <span className="shrink-0 text-white/35">{humanize(step.type)}</span>}
            {step.status && <span className="shrink-0 text-white/45">{humanize(step.status)}</span>}
          </div>
          {step.output && (
            <p className={`pl-5.5 whitespace-pre-wrap break-words text-white/55 [overflow-wrap:anywhere] ${expanded ? "" : "line-clamp-2"}`}>{step.output}</p>
          )}
        </li>
      ))}
    </ol>
  );
}

export function TaskDetailView({ task, expanded }: { task: TaskDetail; expanded: boolean }) {
  const done = task.steps.filter((step) => step.status?.toUpperCase() === "COMPLETED").length;
  const totalSteps = Math.max(task.stepsTotal ?? 0, task.steps.length);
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
      {task.response && (
        <section className="min-w-0 space-y-0.5">
          <h4 className={LABEL}>Response</h4>
          <p className={`${TEXT} whitespace-pre-wrap text-white/70 ${expanded ? "" : "line-clamp-4"}`}>{task.response}</p>
        </section>
      )}
      {task.steps.length > 0 && (
        <section className="min-w-0 space-y-0.5">
          <h4 className={LABEL}>
            {task.steps.length < totalSteps ? `Steps · ${task.steps.length} of ${totalSteps} shown` : `Steps · ${done}/${totalSteps} done`}
          </h4>
          <TaskSteps steps={task.steps} expanded={false} />
        </section>
      )}
    </>
  );
}

/** Image references as thumbnails when they are uploads; others as their reference. */
function TaskImages({ refs }: { refs: string[] }) {
  if (refs.length === 0) return <p className="text-caption text-white/50">No images.</p>;
  const images = refs.map(ref => ({ ref, url: uploadUrl(ref) ?? legacyUploadUrl(ref) }));
  const shown = images.filter((image): image is { ref: string; url: string } => !!image.url);
  const others = images.filter(image => !image.url);
  return (
    <>
      {shown.length > 0 && (
        <div className="flex min-w-0 flex-wrap gap-2">
          <ViewerThumbs
            slides={shown.map(image => ({ src: image.url, original: image.url, alt: "Task image" }))}
            thumbs={shown.map(image => uploadUrl(image.ref) ? `${image.url}/thumb` : image.url)}
            label={index => shown.length > 1 ? `Open task image ${index + 1} of ${shown.length}` : "Open task image"}
            className="block overflow-hidden rounded-lg border border-white/10 hover:border-white/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60"
            imgClassName="block max-h-[120px] max-w-[160px] object-cover" />
        </div>
      )}
      {others.length > 0 && (
        <ul className="min-w-0 space-y-0.5">
          {others.map((image, index) => <li key={`${index}:${image.ref}`} className={`${TEXT} break-all text-white/70`}>{image.ref}</li>)}
        </ul>
      )}
    </>
  );
}

function PageContentView({ content, expanded }: { content: TaskPageContent; expanded: boolean }) {
  switch (content.type) {
    case "task": return <TaskDetailView task={content.task} expanded={expanded} />;
    case "steps": return content.steps.length > 0 ? <TaskSteps steps={content.steps} expanded={expanded} /> : <p className="text-caption text-white/50">No steps.</p>;
    case "images": return <TaskImages refs={content.refs} />;
    case "reviews": return content.reviews.length === 0 ? <p className="text-caption text-white/50">No reviews.</p> : (
      <ResultPage items={content.reviews}>{page => <ul>{page.map((review, index) => (
        <li key={`${index}:${review.at}`}><ReviewRow review={review} expanded={expanded} /></li>
      ))}</ul>}</ResultPage>
    );
    case "text": return content.text.trim()
      ? <p className={`${TEXT} whitespace-pre-wrap text-white/75 ${expanded ? "" : "line-clamp-[12]"}`}>{content.text}</p>
      : <p className="text-caption text-white/50">Empty.</p>;
    case "value": return <ReadableValue value={content.value} />;
  }
}

/** A detail page: which task, which path and which part of it, then the content. */
export function TaskPageView({ page, taskRef, expanded }: { page: TaskDetailPage; taskRef?: string; expanded: boolean }) {
  const range = pageRange(page);
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-white/60" data-task-page={page.path}>
        {taskRef && <TaskIdentity shortId={taskRef} />}
        <code className="min-w-0 break-all rounded bg-white/[0.06] px-1 font-mono text-white/80">{page.path}</code>
        {range && <span className="tabular-nums">{range}</span>}
      </div>
      <PageContentView content={page.content} expanded={expanded} />
    </>
  );
}

function pageNotes(page: TaskDetailPage): string[] {
  const { content } = page;
  return [
    page.slice ? "One page of a longer value, shown as text; the complete value reads once all pages are joined." : null,
    page.more ? "More of this value on the next page." : null,
    content.type === "reviews" && (page.nextPage || content.more) ? "More reviews on the next page." : null,
  ].filter((note): note is string => !!note);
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
    task.images > 0 ? `${plural(task.images, "image")} on the task.` : null,
    task.reviews ? `${plural(task.reviews, "review")} on the task.` : null,
  ].filter((note): note is string => !!note);
}

function readNotes(read: TaskRead): string[] {
  if (read.kind === "task") return detailNotes(read.task);
  if (read.kind === "page") return [...pageNotes(read.page), ...(read.page.content.type === "task" ? detailNotes(read.page.content.task) : [])];
  return [];
}

export function TaskBoardBody(props: ToolResultBodyProps) {
  return <ParsedResultBody {...props} parse={parseTaskBoard} notes={boardNotes}>{(board) => <TaskBoardView board={board} expanded={props.expanded} />}</ParsedResultBody>;
}

export function TaskListBody(props: ToolResultBodyProps) {
  return <ParsedResultBody {...props} parse={parseTaskList} notes={listNotes}>{(view) => <TaskListResultView view={view} />}</ParsedResultBody>;
}

/**
 * tasks_get and tasks_get_context (TASK-3342): the summary, any detail path
 * or page of it, and the older markdown briefing, each read as itself.
 */
export function TaskReadBody(props: ToolResultBodyProps) {
  const ref = str(toolArgs(props.call.arguments).task_id);
  const taskRef = ref && /^TASK-\d+$/.test(ref) ? ref : undefined;
  return (
    <ParsedResultBody {...props} parse={parseTaskRead} notes={readNotes}
      fallback={<TaskResultFallback call={props.call}>{props.fallback}</TaskResultFallback>}>
      {(read) => read.kind === "task" ? <TaskDetailView task={read.task} expanded={props.expanded} />
        : read.kind === "doc" ? <TaskContextView doc={read.doc} expanded={props.expanded} />
          : read.page.content.type === "task" && !pageRange(read.page) ? <TaskDetailView task={read.page.content.task} expanded={props.expanded} />
            : <TaskPageView page={read.page} taskRef={taskRef} expanded={props.expanded} />}
    </ParsedResultBody>
  );
}
