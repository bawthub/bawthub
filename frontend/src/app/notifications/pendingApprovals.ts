import { timeAgo } from "@/lib/timeAgo";
import type { PendingApproval } from "../chat/useChatStore";

/**
 * Pending-approval attention (TASK-1363).
 *
 * The truth source is the per-bot approval store (`pendingApprovalsByBot`),
 * kept live by unified `tool_approval_required` / `approval_resolved` events
 * and the app-level cross-bot hydration. Notification read state and the
 * approval modal's dismissal set are deliberately NOT inputs: marking the bell
 * read or closing the modal must never hide an approval that is still pending.
 */

export interface PendingApprovalEntry {
  botId: string;
  approval: PendingApproval;
}

type ApprovalBuckets = Readonly<Record<string, Readonly<Record<string, PendingApproval>> | undefined>>;

/** Every pending approval across all bots, newest first, in a stable order. */
export function listPendingApprovals(byBot: ApprovalBuckets): PendingApprovalEntry[] {
  const entries: PendingApprovalEntry[] = [];
  for (const [botId, bucket] of Object.entries(byBot)) {
    if (!bucket) continue;
    for (const [requestId, approval] of Object.entries(bucket)) {
      if (requestId && approval) entries.push({ botId, approval });
    }
  }
  return entries.sort((a, b) =>
    (b.approval.receivedAt ?? 0) - (a.approval.receivedAt ?? 0) ||
    a.botId.localeCompare(b.botId) ||
    a.approval.requestId.localeCompare(b.approval.requestId));
}

export function countPendingApprovals(byBot: ApprovalBuckets): number {
  let n = 0;
  for (const bucket of Object.values(byBot)) if (bucket) n += Object.keys(bucket).length;
  return n;
}

export function approvalCountLabel(count: number): string {
  return `${count} approval${count === 1 ? "" : "s"}`;
}

/** Prefix for the document title so a pending approval is visible from another tab. */
export function approvalTitlePrefix(count: number): string {
  return count > 0 ? `(${approvalCountLabel(count)}) ` : "";
}

export function bellAriaLabel(count: number, critical: boolean): string {
  const parts = ["Notifications"];
  if (count > 0) parts.push(`${approvalCountLabel(count)} waiting on you`);
  if (critical) parts.push("critical alert");
  return parts.join(", ");
}

/** What the row says is being approved: the policy label, else the tool name.
 *  An ops_run request reads as its operation plus the arguments that tell two
 *  requests for the same operation apart (TASK-1390). */
export function approvalRowText(approval: Pick<PendingApproval, "toolName" | "arguments" | "prompt" | "label" | "subject">): string {
  return opsRunRowText(approval) || approval.label || approval.subject || approval.toolName || "Tool approval";
}

const TASK_RE = /^TASK-\d+$/i;
const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const DIGEST_RE = /^(sha\d+):([0-9a-f]{16,})$/i;
// The release approval prompt names its pinned source: "Source: owner/repo@<sha>".
const PROMPT_SOURCE_SHA_RE = /^Source:\s*\S+@([0-9a-f]{7,40})\b/im;
const MAX_VALUE = 32;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** One argument as a row token, ranked so the most specific value comes first. */
function argToken(key: string, raw: unknown): { rank: number; text: string } | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "string") {
    if (TASK_RE.test(raw)) return { rank: 0, text: raw.toUpperCase() };
    if (GIT_SHA_RE.test(raw)) return { rank: 1, text: `${key}=${raw.slice(0, 7)}` };
    const digest = DIGEST_RE.exec(raw);
    if (digest) return { rank: 1, text: `${key}=${digest[1]}:${digest[2].slice(0, 8)}` };
    const value = raw.length > MAX_VALUE ? `${raw.slice(0, MAX_VALUE - 1)}…` : raw;
    return { rank: 2, text: `${key}=${value}` };
  }
  if (typeof raw === "object") {
    const compact = JSON.stringify(raw);
    if (compact === "{}" || compact === "[]") return null;
    return { rank: 4, text: `${key}=${compact.length > MAX_VALUE ? `${compact.slice(0, MAX_VALUE - 1)}…` : compact}` };
  }
  return { rank: 3, text: `${key}=${String(raw)}` };
}

/**
 * "release-prod · TASK-1380 · 902835d": the operation's short name, then its
 * arguments with task IDs and hashes first. A release's pinned source SHA comes
 * from its approval prompt; without one the row still shows task and args.
 * Returns "" for anything that isn't an ops_run request with an operation.
 */
export function opsRunRowText(approval: Pick<PendingApproval, "toolName" | "arguments" | "prompt">): string {
  if ((approval.toolName || "").split("__").pop() !== "ops_run") return "";
  const input = asRecord(approval.arguments);
  const operation = typeof input?.operation === "string" ? input.operation.trim() : "";
  if (!operation) return "";
  const tokens = Object.entries(asRecord(input?.args) ?? {})
    .map(([key, value], order) => ({ order, token: argToken(key, value) }))
    .filter((item): item is { order: number; token: { rank: number; text: string } } => item.token !== null)
    .sort((a, b) => a.token.rank - b.token.rank || a.order - b.order)
    .map((item) => item.token.text);
  const sourceSha = PROMPT_SOURCE_SHA_RE.exec(approval.prompt || "")?.[1];
  if (sourceSha) {
    const tasks = tokens.filter((text) => TASK_RE.test(text)).length;
    tokens.splice(tasks, 0, sourceSha.slice(0, 7));
  }
  return [operation.split(".").pop() || operation, ...tokens].join(" · ");
}

export interface ApprovalAge {
  /** "5m ago", or "" when the time is unknown. */
  relative: string;
  /** Local clock time, with the date once it is not today. */
  clock: string;
  /** Full local date and time for the hover/long-press title. */
  exact: string;
  iso: string;
}

/** When the request was made, for the row's age label. */
export function approvalAge(receivedAt: number | undefined, now = Date.now()): ApprovalAge | null {
  if (!receivedAt || !Number.isFinite(receivedAt)) return null;
  const date = new Date(receivedAt);
  const iso = date.toISOString();
  const sameDay = date.toDateString() === new Date(now).toDateString();
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return {
    relative: timeAgo(iso, now),
    clock: sameDay ? time : `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`,
    exact: date.toLocaleString(),
    iso,
  };
}
