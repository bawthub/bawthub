/** Read a failed "Interrupt now" answer (TASK-1300).
 *
 * The app passes the bridge's refusal through as the 409 `detail`: a stable
 * code, optionally followed by `: <uuid>(<origin>), …` naming the commands
 * that blocked it (llm-bawt `ClaudeActiveRun.escalate`). A refusal is never
 * silent: every code, known or not, becomes a plain-words reason shown next
 * to an inline Stop. Only an outcome the bridge could not settle is reported
 * as uncertain rather than refused. */
import { asSentence } from "@/lib/asSentence";

export type EscalationFailure =
  | { kind: "started" }
  | { kind: "refused"; reason: string }
  | { kind: "uncertain"; detail: string };

/** The bridge cannot say whether the interrupt or its replay took effect. */
const UNCERTAIN_CODES = new Set(["escalation_uncertain"]);

const REASONS: Record<string, string> = {
  escalation_unsupported_cli: "this bot's CLI can't be interrupted from here.",
  escalation_unsupported_sdk: "this bot's bridge can't interrupt its CLI.",
  steer_unframed: "this bot's bridge needs the app update before it can interrupt.",
  unknown_user_steer: "the bridge no longer holds this message.",
  no_active_run: "the turn already ended.",
  run_finishing: "the turn was already finishing.",
  escalation_not_cancelled: "this message had already reached the bot.",
  escalation_missing_receipt: "the CLI didn't confirm the interrupt.",
  escalation_barrier_timeout: "the CLI didn't confirm the interrupt in time.",
  escalation_started_in_sweep: "a queued message had already started",
  escalation_survivors: "the CLI still had messages in flight",
};

/** `"3f2a…(bot), 91c0…(user)"` → `"a bot message and one of your messages"`. */
function describeBlockers(list: string): string {
  const origins = [...list.matchAll(/\(([a-z]+)\)/g)].map((match) => match[1]);
  if (origins.length === 0) return "";
  const counts = new Map<string, number>();
  for (const origin of origins) counts.set(origin, (counts.get(origin) ?? 0) + 1);
  const parts = [...counts].map(([origin, count]) => {
    if (origin === "user") return count === 1 ? "one of your messages" : `${count} of your messages`;
    const kind = origin === "bot" ? "bot" : origin;
    return count === 1 ? `a ${kind} message` : `${count} ${kind} messages`;
  });
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

export function classifyEscalationFailure(status: number | null, detail: string): EscalationFailure {
  const text = detail.trim();
  if (text.includes("steer_already_started")) return { kind: "started" };
  const code = text.split(":", 1)[0].trim();
  if (status === 504 || status === null || UNCERTAIN_CODES.has(code)) return { kind: "uncertain", detail: text };
  const known = REASONS[code];
  if (known) {
    const blockers = describeBlockers(text.slice(code.length));
    const reason = blockers ? `${known.replace(/\.$/, "")} (${blockers}).` : asSentence(known);
    return { kind: "refused", reason: `Couldn't interrupt: ${reason}` };
  }
  return { kind: "refused", reason: `Couldn't interrupt${text ? ` (${text})` : ""}.` };
}
