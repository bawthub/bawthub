import { normalizeSchedulerOrigin } from "../history/schedulerOrigin";
import type { Message } from "../messageTypes";
import { formatMessageTimestamp } from "../chatTimestamps";
import { hasAttachment, mergedMessages, plainLine } from "./queuedRuns";

/**
 * TASK-4733: a message BawtHub itself sent the bot (a finished job, a skipped
 * wake-up, an alert) starts folded to one line, like a message that waited. The
 * bot needs its instructions and JSON; the reader needs what happened.
 */
export function isSystemNotice(message: Message): boolean {
  if (message.role !== "user" || !message.id || hasAttachment(message)) return false;
  const { entityType, entityId } = message.author ?? {};
  return entityType === "system" || entityId === "system"
    || (entityType === "bot" && normalizeSchedulerOrigin(message.scheduler) !== null);
}

interface Notice {
  /** What follows the heading. */
  rest: string;
  /** What follows the bracketed instructions. */
  after: string;
  /** The notice's line of JSON, or {}. */
  facts: Record<string, unknown>;
  nameOf: (botId: string) => string;
}

const said = (value: unknown) => typeof value === "string" ? value.trim() : "";
const join = (...parts: unknown[]) => parts.map(said).filter(Boolean).join(": ");
const card = ({ facts }: Notice) => said(facts.title) || said(facts.task) || said(facts.task_id);

const about = (what: string, pattern: RegExp) => ({ rest, nameOf }: Notice) => {
  const [, bot, task] = pattern.exec(rest) ?? [];
  return bot && join(`Message to ${nameOf(bot)} ${what}`, /^TASK-\d+$/.test(task) ? task : "");
};
const SENT = /^your message \S+ to (\S+) \(task: ([^)]*)\)/;

/** `Name (id) has been down since …`: the name first, for a line cut short on a phone. */
const monitor = (what: string) => ({ rest }: Notice) => {
  const [, name, when] = /^(.+?)(?: \([^)\s]+\))? (?:has been down|is back up) ((?:since|at) \S+?)\.?(?:\s|$)/.exec(rest) ?? [];
  return name && `${what}: ${name}, ${when}`;
};

/** `<topic>, Tuesday, December 29`: the topic last, since it can be long and have commas of its own. */
const reportRequest = (cadence: string) => ({ rest }: Notice) => {
  const [, topic, month, day] = /^(.+), \w+, (\w{3})\w* (\d+)$/.exec(rest.split("\n")[0]) ?? [];
  return topic && `${cadence} report request · ${month} ${day} · ${topic}`;
};

const PAGE_ENDED: Record<string, string> = {
  cleared: "the check is gone", done: "finished", cancelled: "cancelled", expired: "nobody got to it in time", lost: "the browser stopped",
};

/** The line for each heading llm-bawt sends. One that can't read its notice
 *  returns nothing, and gets the general line like any heading not listed. */
const LINES: Record<string, (notice: Notice) => string | undefined> = {
  "Finished work": (n) => said(n.facts.done_by) && join(`${n.nameOf(said(n.facts.done_by))} finished`, card(n)),
  "Card to check": (n) => card(n) && join("Card to check", card(n)),
  "Daily report": reportRequest("Daily"),
  "Weekly report": reportRequest("Weekly"),
  "First hello": () => "Asked to say hello",
  "Ops job receipt": ({ facts }) => {
    const state = said(facts.state);
    return said(facts.operation) && join(state === "succeeded" && !said(facts.error_text) ? "Job finished"
      : state === "cancelled" ? "Job cancelled" : "Job failed", facts.operation);
  },
  "Ops resume": ({ facts }) => said(facts.operation) && `Back to work after ${said(facts.operation)}`,
  "Ops quiesce request": () => "Asked to pause for a waiting operation",
  "Chain check": (n) => card(n) && join(n.rest.startsWith("an event") ? "What a card waited for has happened" : "Card needs a next step", card(n)),
  "Chain check escalation": (n) => card(n) && join("Card is stuck", card(n)),
  "Approval requested": ({ rest, nameOf }) => {
    const [, bot, operation, title] = /^(\S+) asks to run the ops operation (\S+) \("([^"]*)"/.exec(rest) ?? [];
    return bot && join(`Approval requested by ${nameOf(bot)}`, title || operation);
  },
  "Approval decided": ({ rest }) => {
    const [, operation, status] = / to run (\S+) is now (\w+)/.exec(rest) ?? [];
    return operation && join(`Approval ${status}`, operation);
  },
  "Approval result not delivered": ({ rest }) => join("Approval result didn't arrive", /^Your request to use (\S+)/.exec(rest)?.[1]),
  "Delegated delivery failed": about("failed", /^Worker: ([^;]+); task: ([^;]+);/),
  "Delivery cancelled": about("cancelled", SENT),
  "Delivery stopped": about("stopped", SENT),
  "Wake-up skipped": ({ facts }) => join("Wake-up skipped", said(facts.reason).replace(/^Skipped:\s*/, "")),
  "Wake-up failed": ({ facts }) => join("Wake-up failed", said(facts.task) || said(facts.task_id)),
  "Restart retry": ({ after, nameOf }) => join("Picked up again after a restart", noticeLine(after, nameOf)),
  "GitHub Actions failed": ({ rest }) => {
    const run = /^\S+ · ([^\n]+)/.exec(rest)?.[1];
    return run && join("GitHub failed", run);
  },
  "Monitor alert": monitor("Down"),
  "Monitor still down": monitor("Still down"),
  "Monitor recovered": monitor("Back up"),
  "House move": ({ rest }) => `Moved to ${/\binto house (\w+)/.exec(rest)?.[1] ?? "another house"}, carrying on`,
  "System notice": ({ facts }) => PAGE_ENDED[said(facts.ended)] && join("Web page handoff over", PAGE_ENDED[said(facts.ended)]),
};

/** `[Heading: …]`, `[Heading] …` or `[Heading — aside] …`. */
const HEADING = /^\[([^\]:\n—]{2,60}?)(?: — [^\]\n]*)?(?::\s*|\]\s*)/;
const WAKE_UP = /^\[Scheduled wake-up from [^\]\n]*\]\s*/;
/** The provenance line above text relayed from outside. */
const PROVENANCE = /^\{"untrusted_content":[^\n]*\n+/;
const ENVELOPE = /^Message from bot '([^']+)':\s*/;
const ISO_TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/g;

function factsOf(text: string): Record<string, unknown> {
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try { return JSON.parse(line) as Record<string, unknown>; } catch { /* cut short, or not JSON */ }
  }
  return {};
}

/** Any notice's line: its heading, then its first sentence unless that is JSON or about it. */
function generalLine(heading: string, { rest, facts }: Notice): string {
  const sentence = /^[^\n]*?(?=[.;!?]?(?:\s*\n|\s*$)|[.;!?]\s|\]\s*\n|\]\s*$)/.exec(rest)?.[0] ?? "";
  const plain = !sentence.startsWith("{") && !/\bJSON\b/.test(sentence);
  const what = plain ? sentence : said(facts.title) || said(facts.operation);
  // The author tab already says System.
  return /^System( notice)?$/.test(heading) && what ? what.charAt(0).toUpperCase() + what.slice(1) : join(heading, what);
}

/** A notice in one line of plain words, never its brackets or JSON. */
export function noticeLine(text: string, nameOf: (botId: string) => string): string {
  const own = text.trimStart().replace(PROVENANCE, "");
  const merged = ENVELOPE.test(own) ? null : mergedMessages(own);
  if (merged) return `${merged.count} messages: ${noticeLine(merged.first, nameOf)}`;
  const sender = ENVELOPE.exec(own);
  const body = sender ? own.slice(sender[0].length) : own;
  const from = sender && sender[1] !== "system" ? `${nameOf(sender[1])}: ` : "";
  return from + bodyLine(body, nameOf).replace(ISO_TIME, (time) => formatMessageTimestamp(time)?.withDay ?? time);
}

const CHECK = /^(TASK-\d+:\s*)?(?:check|see) (?:whether|if) (?:the )?(\S)([^\n]*?)(?:[.;?](?=\s|$)|\n|$)/i;

/** "Check whether the import finished. …" reads "Wake-up check: Import finished?".
 *  A phone would cut the line before its subject, and "check" stays in view so a
 *  cut line can't read as the answer. */
function wakeUpLine(prompt: string): string {
  const [, task = "", first, more] = CHECK.exec(prompt) ?? [];
  return first ? `Wake-up check: ${task}${first.toUpperCase()}${more}?` : `Wake-up: ${prompt}`;
}

function bodyLine(body: string, nameOf: (botId: string) => string): string {
  if (WAKE_UP.test(body)) return plainLine(wakeUpLine(body.replace(WAKE_UP, "")));
  const heading = HEADING.exec(body);
  if (!heading) return body.startsWith("{") ? "System notice" : plainLine(body);
  const notice: Notice = {
    rest: body.slice(heading[0].length), after: body.replace(/^[\s\S]*?\]\s*/, ""), facts: factsOf(body), nameOf,
  };
  return plainLine(LINES[heading[1]]?.(notice) || generalLine(heading[1], notice));
}
