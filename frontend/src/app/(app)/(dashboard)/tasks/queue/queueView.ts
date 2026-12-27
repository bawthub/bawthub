/* TASK-2484: plain-language reading of the delivery queue snapshot. Pure, so
   the page renders interpretation and keeps raw transport text as detail. */
import { senderKind } from "@/lib/bots/senderName";

export interface Head {
  id: string; sender: string; author_type: string; author: string; kind: string | null;
  mode: string | null; lane: string; prompt_schedule: boolean; available_at: string;
  attempt: number; created_at: string; preview: string;
}
export interface InFlight {
  id: string; status: string; mode: string | null; attempt: number; sender: string;
  dispatch_started_at: string | null; transport_accepted_at: string | null;
  lease_expires_at: string | null; steer_uncertain: boolean;
}
export interface Failure { id: string; status: string; sender: string; at: string; last_error: string | null }
export interface BotQueue {
  bot_id: string;
  waiting: { count: number; oldest_age_seconds: number | null; head: Head | null };
  in_flight: InFlight[];
  open_turn: boolean;
  recent_failures: { count: number; latest: Failure[] };
}

/** Busy means work now. Past problems never make a bot look busy. */
export const isActive = (q: BotQueue) => q.waiting.count > 0 || q.in_flight.length > 0 || q.open_turn;

/** Who sent it, worded for the middle of a sentence. */
export function senderLabel(sender: string): string {
  const kind = senderKind(sender);
  return kind === "scheduler" ? "a scheduled prompt" : kind === "system" ? "the system" : sender;
}

export type IssueKind = "routine" | "unconfirmed" | "problem";
export interface Issue { kind: IssueKind; title: string; explain: string }

/** Known reasons are translated only as far as the reason supports; anything
 *  else is reported as unrecognized, never guessed. */
export function readIssue(f: Pick<Failure, "status" | "last_error">): Issue {
  const status = f.status.toUpperCase();
  const err = (f.last_error ?? "").trim();
  if (status === "CANCELLED") {
    if (err === "not_needed:no_active_run")
      return { kind: "routine", title: "Skipped, nothing to steer", explain: "The bot wasn't in a turn, so this steer-only message wasn't needed." };
    if (err === "not_needed:run_ended")
      return { kind: "routine", title: "Skipped, turn already over", explain: "The turn this was meant for had already ended." };
    if (err === "not_needed:unsupported_backend")
      return { kind: "routine", title: "Skipped, can't be steered", explain: "This bot can't take messages mid-turn." };
    if (err === "not_needed:control_revoked" || err === "not_needed:control_released")
      return { kind: "routine", title: "Skipped, control message withdrawn", explain: "A queued control message was withdrawn before it was needed." };
    if (/^not_needed:steer_\w*unsupported$/.test(err))
      return { kind: "routine", title: "Skipped, can't be steered", explain: "The running turn couldn't take this kind of mid-turn message." };
    // Any other not_needed reason is a skip by contract; don't guess its meaning.
    if (err.startsWith("not_needed:"))
      return { kind: "routine", title: "Skipped, not needed", explain: "The system decided this message wasn't needed." };
    if (/occurrence cancellation requested/i.test(err))
      return { kind: "routine", title: "Scheduled run cancelled", explain: "This scheduled run was cancelled on purpose." };
    return { kind: "problem", title: "Cancelled", explain: err ? "Cancelled for a reason this page doesn't recognize. See details." : "Cancelled with no reason recorded." };
  }
  if (/did not finalize/i.test(err))
    return { kind: "unconfirmed", title: "Finish not confirmed", explain: "The turn started, but its end was never recorded. The work may still have finished; this doesn't mean it was lost." };
  if (/no sdk messages for/i.test(err))
    return { kind: "problem", title: "Turn stopped, no progress", explain: "The turn produced no output for 5 minutes and was stopped. Whether the message was handled before that isn't known." };
  if (/chat\.steer timed out/i.test(err))
    return { kind: "unconfirmed", title: "Steer not confirmed", explain: "Couldn't confirm the message reached the running turn in time." };
  if (/turn ended unsuccessfully/i.test(err))
    return { kind: "problem", title: "Turn ended with an error", explain: "The turn this started finished unsuccessfully." };
  return { kind: "problem", title: "Failed", explain: err ? "Failed for a reason this page doesn't recognize. See details." : "Failed with no reason recorded." };
}

/** `unlisted` rows were counted by the server but not sent, so unclassified.
 *  A bot is all-routine only when every counted row was classified routine. */
export interface BotIssues {
  bot_id: string; total: number; routine: number; unlisted: number; allRoutine: boolean;
  shown: Array<Failure & { issue: Issue }>;
}

/** Per-bot history, with routine skips/cancellations counted, not listed.
 *  `total` is the server's 24 h count; only `latest` rows are classified. */
export function summarizeIssues(q: BotQueue): BotIssues {
  const read = q.recent_failures.latest.map((f) => ({ ...f, issue: readIssue(f) }));
  const shown = read.filter((r) => r.issue.kind !== "routine");
  const routine = read.length - shown.length;
  const unlisted = Math.max(0, q.recent_failures.count - read.length);
  return { bot_id: q.bot_id, total: q.recent_failures.count, routine, unlisted, allRoutine: !shown.length && !unlisted, shown };
}

/** One-line state of the fleet for the page header. */
export function headline(queues: ReadonlyArray<BotQueue>): string {
  const working = queues.filter((q) => q.open_turn || q.in_flight.length > 0).length;
  const waiting = queues.reduce((n, q) => n + q.waiting.count, 0);
  if (!working && !waiting) return "All bots are idle. Nothing is waiting.";
  const parts = [];
  if (working) parts.push(`${working} bot${working === 1 ? " is" : "s are"} working`);
  parts.push(waiting ? `${waiting} message${waiting === 1 ? "" : "s"} waiting` : "nothing waiting");
  return `${parts.join(", ")}.`;
}
