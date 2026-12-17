import type { ToolActivityCall } from "../activity/agentActivity";
import { normalizeToolName } from "../toolPresentation";
import { asRecord, clip, finishedResult, humanize, num, plural, str, toolArgs, unwrapToolResult } from "./parse";
import { receipt, taskRef } from "./taskWriteResults";

export interface Finding {
  title: string;
  severity: string;
  resolution?: string;
  detail?: string;
  example?: string;
  note?: string;
  file?: string;
  line?: number;
  deferredTo?: string;
}

export interface Review {
  verdict: string;
  stage: string;
  body?: string;
  author?: string;
  at?: string;
  round?: number;
  findings: Finding[];
  warning?: string;
}

type ReviewView =
  | { kind: "review"; review: Review }
  | { kind: "list"; reviews: Review[]; total?: number; more: boolean }
  | { kind: "finding"; finding: Finding };

function findingOf(input: unknown): Finding | null {
  const raw = receipt(input);
  const title = str(raw?.title);
  const severity = str(raw?.severity);
  if (!raw || !title || !severity) return null;
  const deferral = asRecord(raw.deferral);
  return {
    title, severity, resolution: str(raw.resolution), detail: str(raw.detail), example: str(raw.failureScenario),
    note: str(raw.resolutionNote), file: str(raw.file), line: num(raw.line),
    deferredTo: taskRef(deferral?.taskRef) ?? taskRef(asRecord(deferral?.task)?.shortId),
  };
}

export function reviewOf(input: unknown): Review | null {
  const raw = receipt(input);
  const verdict = str(raw?.verdict);
  const stage = str(raw?.stage);
  if (!raw || !verdict || !stage || !Array.isArray(raw.findings)) return null;
  const findings = raw.findings.map(findingOf).filter((row): row is Finding => row !== null);
  if (findings.length !== raw.findings.length) return null;
  return {
    verdict, stage, findings, body: str(raw.body), author: str(raw.actorId), at: str(raw.createdAt),
    round: num(raw.round), warning: str(raw.targetRevisionWarning),
  };
}

export function parseTaskReview(name: string, result: unknown): ReviewView | null {
  const tool = normalizeToolName(name);
  return unwrapToolResult<ReviewView>(result, value => {
    const raw = receipt(value);
    if (!raw) return null;
    if (tool === "tasks_reviews_resolve_finding") {
      const finding = findingOf(asRecord(raw.finding) ?? raw);
      return finding?.resolution ? { kind: "finding", finding } : null;
    }
    if (tool === "tasks_reviews_list" && Array.isArray(raw.reviews)) {
      const reviews = raw.reviews.map(reviewOf).filter((row): row is Review => row !== null);
      if (reviews.length !== raw.reviews.length) return null;
      return { kind: "list", reviews, total: num(raw.total), more: !!str(raw.nextCursor) };
    }
    if (tool === "tasks_reviews_add") {
      const review = reviewOf(asRecord(raw.review) ?? raw);
      return review ? { kind: "review", review } : null;
    }
    return null;
  });
}

export const reviewTaskRef = (args: unknown) => taskRef(toolArgs(args).task_id);

const VERDICTS: Record<string, string> = { APPROVE: "Approved", APPROVE_WITH_CHANGES: "Approved with changes", REQUEST_CHANGES: "Changes requested", COMMENT: "Comment" };
export function verdictLabel(verdict: string) {
  return Object.hasOwn(VERDICTS, verdict) ? VERDICTS[verdict] : humanize(verdict);
}

export function taskReviewSummary(call: ToolActivityCall): string | null {
  const view = finishedResult(call, raw => parseTaskReview(call.name, raw));
  if (!view) return null;
  const ref = reviewTaskRef(call.arguments);
  const detail = view.kind === "finding" ? [humanize(view.finding.resolution ?? "resolved"), clip(view.finding.title, 56)] :
    view.kind === "review" ? [verdictLabel(view.review.verdict), plural(view.review.findings.length, "finding")] :
      [view.total != null && view.total > view.reviews.length ? `${view.reviews.length} of ${plural(view.total, "review")}` : plural(view.reviews.length, "review"),
        view.reviews[0] && `Latest: ${verdictLabel(view.reviews[0].verdict)}`];
  return [ref, ...detail].filter(Boolean).join(" · ");
}
