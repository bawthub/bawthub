"use client";

import { useCallback } from "react";
import type { ToolResultBodyProps } from "./bodyProps";
import { BAD, BotSlug, GOOD, LABEL, ParsedResultBody, PILL, TaskIdentity, TaskResultFallback, TEXT, WAIT, When } from "./ResultBodyParts";
import { ResultPage } from "./ResultPage";
import { humanize, mcpTool, plural } from "./parse";
import { parseTaskWrite, parseStepWrite, taskRef } from "./taskWriteResults";
import { parseTaskReview, reviewTaskRef, verdictLabel } from "./taskReviewResults";
import { parseProjectResult } from "./projectResults";

const ROW = "min-w-0 space-y-1 border-b border-white/[0.08] py-1.5 last:border-b-0";
const META = "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-white/70 [overflow-wrap:anywhere]";
const PROSE = `${TEXT} whitespace-pre-wrap`;

const hasTaskIdentityFallback = mcpTool("tasks_create", "tasks_update");

export function TaskWriteBody(props: ToolResultBodyProps) {
  const { call, expanded } = props;
  const parse = useCallback((raw: unknown) => parseTaskWrite(call, raw), [call]);
  const fallback = hasTaskIdentityFallback(call.name)
    ? <TaskResultFallback call={call}>{props.fallback}</TaskResultFallback>
    : props.fallback;
  return (
    <ParsedResultBody {...props} fallback={fallback} parse={parse} notes={value => value.notes ?? []}>
      {({ action, task, shortId, reference, outcome, submittedOutcome, fields, dependencies }) => <>
        <div className={META}>
          {shortId && <TaskIdentity shortId={shortId} status={task?.status} />}
          <span>{action}{reference && ` · ${reference}`}</span>
        </div>
        {task && <p className={`${TEXT} font-medium`}>{task.title}</p>}
        {(outcome || submittedOutcome) && <p className={`${PROSE} ${expanded ? "" : "line-clamp-3"}`}>
          <span className={LABEL}>{outcome ? "Outcome" : "Submitted outcome"}</span> {outcome ?? submittedOutcome}
        </p>}
        {fields && fields.length > 0 && (
          <dl className="min-w-0" aria-label="Updated fields">
            {fields.map((field, index) => <div className={ROW} key={`${field.label}:${index}`}>
              <dt className={LABEL}>{field.label}</dt>
              <dd className={`${PROSE} ${expanded ? "" : "line-clamp-2"}`}>
                {field.before != null && <><span className="text-white/60">{field.before}</span>{" → "}</>}
                {field.after ?? <span className="text-white/60">Saved value not returned</span>}
              </dd>
            </div>)}
          </dl>
        )}
        {dependencies && <section className="min-w-0 space-y-1">
          <h4 className={LABEL}>Current dependencies</h4>
          {dependencies.length === 0 ? <p className={TEXT}>None.</p> : <ul>{dependencies.map(dep => <li className={ROW} key={dep.shortId}>
            <div className={META}><TaskIdentity shortId={dep.shortId} status={dep.status} /></div>
            <p className={TEXT}>{dep.title}</p>
          </li>)}</ul>}
        </section>}
      </>}
    </ParsedResultBody>
  );
}

export function StepWriteBody(props: ToolResultBodyProps) {
  const { call, expanded } = props;
  const parse = useCallback((raw: unknown) => parseStepWrite(call, raw), [call]);
  return (
    <ParsedResultBody {...props} parse={parse}>
      {({ action, ref, steps, counts, deleted }) => <>
        <div className={META}>
          {taskRef(ref) && <TaskIdentity shortId={ref!} />}
          <span>{action}{deleted != null && ` · ${plural(deleted, "step")}`}</span>
          {ref && !taskRef(ref) && <span>Task {ref}</span>}
        </div>
        {steps.length > 0 && <ResultPage items={steps}>{page => <ul>{page.map((step, index) => (
          <li className={ROW} key={`${index}:${step.title}`}>
            <div className={META}><span className={`${TEXT} font-medium`}>{step.title}</span>{step.status && <span>{humanize(step.status)}</span>}</div>
            {step.output && <p className={`${PROSE} ${expanded ? "" : "line-clamp-2"}`}>{step.output}</p>}
          </li>
        ))}</ul>}</ResultPage>}
        {counts.length > 0 && <p className={META}><span className={LABEL}>Checklist</span> {counts.map(({ status, count }) => `${count} ${humanize(status).toLowerCase()}`).join(" · ")}</p>}
      </>}
    </ParsedResultBody>
  );
}

type ReviewView = NonNullable<ReturnType<typeof parseTaskReview>>;
type Review = Extract<ReviewView, { kind: "review" }>["review"];
type Finding = Extract<ReviewView, { kind: "finding" }>["finding"];

function FindingRow({ finding, expanded }: { finding: Finding; expanded: boolean }) {
  return <div className="min-w-0 space-y-1 border-l border-white/15 pl-2">
    <div className={META}>
      <span className={`${PILL} ${finding.severity === "BLOCKER" ? BAD : WAIT}`}>{humanize(finding.severity)}</span>
      {finding.resolution && <span>{humanize(finding.resolution)}</span>}
      {finding.deferredTo && <TaskIdentity shortId={finding.deferredTo} />}
    </div>
    <p className={`${TEXT} font-medium`}>{finding.title}</p>
    {finding.file && <p className={META}>{finding.file}{finding.line != null && `:${finding.line}`}</p>}
    {finding.detail && <p className={`${PROSE} ${expanded ? "" : "line-clamp-2"}`}>{finding.detail}</p>}
    {expanded && finding.example && <p className={PROSE}><span className={LABEL}>Failure scenario</span> {finding.example}</p>}
    {finding.note && <p className={PROSE}><span className={LABEL}>Resolution note</span> {finding.note}</p>}
  </div>;
}

export function ReviewRow({ review, expanded }: { review: Review; expanded: boolean }) {
  const tone = review.verdict === "REQUEST_CHANGES" ? BAD : review.verdict.startsWith("APPROVE") ? GOOD : WAIT;
  return <article className={ROW}>
    <div className={META}>
      <span className={`${PILL} ${tone}`}>{verdictLabel(review.verdict)}</span>
      <span>{humanize(review.stage)}{review.round != null && ` · Round ${review.round}`}</span>
      {review.author && <BotSlug slug={review.author} />}
      <When at={review.at} />
    </div>
    {review.body && <p className={`${PROSE} ${expanded ? "" : "line-clamp-3"}`}>{review.body}</p>}
    {review.warning && <p className={TEXT}>{review.warning}</p>}
    {review.findings.length > 0 && <>
      <h4 className={LABEL}>{plural(review.findings.length, "finding")}</h4>
      <ResultPage items={review.findings}>{page => <ul className="space-y-2">{page.map((finding, index) => (
        <li key={`${index}:${finding.title}`}><FindingRow finding={finding} expanded={expanded} /></li>
      ))}</ul>}</ResultPage>
    </>}
  </article>;
}

export function TaskReviewBody(props: ToolResultBodyProps) {
  const { call, expanded } = props;
  const parse = useCallback((raw: unknown) => parseTaskReview(call.name, raw), [call.name]);
  const ref = reviewTaskRef(call.arguments);
  return <ParsedResultBody {...props} parse={parse}>
    {view => <>
      {ref && <div className={META}><TaskIdentity shortId={ref} /></div>}
      {view.kind === "review" ? <ReviewRow review={view.review} expanded={expanded} /> : view.kind === "finding" ?
        <FindingRow finding={view.finding} expanded={expanded} /> : <>
          {view.reviews.length === 0 ? <p className={TEXT}>No reviews returned.</p> : (
            <ResultPage items={view.reviews}>{page => <ul>{page.map((review, index) => (
              <li className={ROW} key={`${index}:${review.at}`}><ReviewRow review={review} expanded={expanded} /></li>
            ))}</ul>}</ResultPage>
          )}
          {(view.more || (view.total != null && view.total > view.reviews.length)) && <p className={META}>
            {view.total != null ? `${view.reviews.length} of ${plural(view.total, "review")} returned.` : "More reviews available."}
          </p>}
        </>}
    </>}
  </ParsedResultBody>;
}

type Project = Extract<NonNullable<ReturnType<typeof parseProjectResult>>, { kind: "project" }>["project"];

function ProjectRow({ project, expanded }: { project: Project; expanded: boolean }) {
  return <section className={ROW}>
    <h4 className={`${TEXT} font-medium`}>{project.name}</h4>
    <div className={META}>
      {project.owner && <BotSlug slug={project.owner} />}
      {project.taskCount != null && <span>{plural(project.taskCount, "task")}</span>}
    </div>
    {project.description && <p className={PROSE}>{project.description}</p>}
    {project.instructions && <p className={`${PROSE} ${expanded ? "" : "line-clamp-3"}`}><span className={LABEL}>Instructions</span> {project.instructions}</p>}
    {project.tasks.length > 0 && <ResultPage items={project.tasks}>{page => <ul>{page.map(task => <li className={ROW} key={task.shortId}>
      <div className={META}><TaskIdentity shortId={task.shortId} status={task.status} /></div><p className={TEXT}>{task.title}</p>
    </li>)}</ul>}</ResultPage>}
  </section>;
}

/** A listed project reads as one line: name, owner, task count (TASK-3605). */
function ProjectLine({ project }: { project: Project }) {
  return <div className="flex min-w-0 items-center gap-2 border-b border-white/[0.08] py-1 last:border-b-0">
    <span className={`${TEXT} min-w-0 flex-1 truncate font-medium`} title={project.description || project.name}>{project.name}</span>
    {project.owner && <BotSlug slug={project.owner} />}
    {project.taskCount != null && <span className="shrink-0 text-caption tabular-nums text-white/60">{plural(project.taskCount, "task")}</span>}
  </div>;
}

export function ProjectResultBody(props: ToolResultBodyProps) {
  const { call, expanded } = props;
  const parse = useCallback((raw: unknown) => parseProjectResult(call, raw), [call]);
  return <ParsedResultBody {...props} parse={parse}>
    {view => view.kind === "deleted" ? <p className={TEXT}>Deleted project{view.ref && ` · ${view.ref}`}</p> :
      view.kind === "project" ? <>{view.action && <p className={META}>{view.action}</p>}<ProjectRow project={view.project} expanded={expanded} /></> :
        view.projects.length === 0 ? <p className={TEXT}>No projects returned.</p> : (
          <ResultPage items={view.projects}>{page => <ul>{page.map((project, index) => <li key={`${index}:${project.name}`}><ProjectLine project={project} /></li>)}</ul>}</ResultPage>
        )}
  </ParsedResultBody>;
}
