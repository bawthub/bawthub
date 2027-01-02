/**
 * TASK-4802: the `web_browse` calls of a chat, gathered into browser sessions. One
 * browser is one card, at its first call; its later calls, in the same reply or a
 * later one, are steps of that card. React-free.
 */
import { toolCallFailed, type ToolActivityCall } from "../activity/agentActivity";
import { compareCalls } from "../interleave";
import { imageAttachments, type MessageAttachment } from "../messageTypes";
import { toolReaderKey } from "../toolIdentity";
import { browseFacts } from "../toolResults/browserResults";
import { str, toolArgs } from "../toolResults/parse";
import type { TurnRenderItem } from "../turnModel";

/** The browser closes by itself after this long without a step (`IDLE_SECONDS` in llm-bawt's web_browse). */
const BROWSER_IDLE_MS = 300_000;

export interface BrowseStep {
  key: string;
  call: ToolActivityCall;
  /** 1 for the session's first step. */
  number: number;
  action: string;
  pending: boolean;
  failed: boolean;
  picture: MessageAttachment | null;
  /** The page's title after the step. */
  title: string | null;
  /** What went wrong, as the tool said it to the bot. */
  error: string | null;
}

/** `ended`: the browser closed, or no running turn holds the session's last step. */
export type BrowseState = "live" | "idle" | "ended";

export interface BrowseSession {
  /** Its first call, where the card is. */
  key: string;
  steps: BrowseStep[];
  state: BrowseState;
  /** The step that put a page in front of the user, until a later step worked. */
  handoff: BrowseStep | null;
}

export interface BrowseSessions {
  sessions: BrowseSession[];
  byCall: ReadonlyMap<string, { session: BrowseSession; step: BrowseStep }>;
}

/** Cheap enough to ask of every call in the chat. */
export const isBrowseCall = (call: { name: string; parentToolUseId?: string | null }): boolean =>
  call.name.endsWith("web_browse") && !call.parentToolUseId;

type Facts = Pick<BrowseStep, "action" | "pending" | "failed" | "picture" | "title" | "error">;
/** Calls are reference-stable until they change, so each is read once. */
const read = new WeakMap<ToolActivityCall, Facts>();

function factsOf(call: ToolActivityCall): Facts {
  let facts = read.get(call);
  if (!facts) {
    const pending = call.status === "pending";
    const said = pending ? null : browseFacts(call.result);
    facts = {
      action: str(toolArgs(call.arguments).action) ?? "",
      pending,
      failed: toolCallFailed(call),
      picture: imageAttachments(call.attachments).at(-1) ?? null,
      title: str(said?.title) ?? null,
      error: str(said?.error) ?? null,
    };
    read.set(call, facts);
  }
  return facts;
}

/** The step found no browser: it had closed before it. */
export const foundItClosed = (step: Pick<BrowseStep, "failed" | "error">): boolean =>
  step.failed && !!step.error?.startsWith("No page is open");

const lastWorked = (steps: readonly BrowseStep[]) => steps.findLast((step) => !step.failed && !step.pending);

const signedIn = (call: ToolActivityCall) => toolArgs(call.arguments).signed_in === true;

/** Whether `call` starts a new browser after `steps`. Only `open` can; until its arguments are written it isn't known. */
function startsAnother(steps: BrowseStep[], call: ToolActivityCall, { action, pending, failed }: Facts): boolean {
  if (action && action !== "open") return false;
  const last = steps[steps.length - 1];
  if ((last.action === "done" && !last.failed && !last.pending) || steps.some(foundItClosed)) return true;
  if (!action) return false;
  // A page handed to the user stays open for as long as they need, and an open is refused until they are done.
  const handed = lastWorked(steps)?.action === "handoff";
  if (handed && (pending || failed)) return false;
  const opens = steps.filter((step) => step.action === "open");
  const opened = lastWorked(opens) ?? opens.at(-1);
  if (opened && signedIn(opened.call) !== signedIn(call)) return true;
  return !handed && Date.parse(call.createdAt) - Date.parse(last.call.createdAt) > BROWSER_IDLE_MS;
}

/** One turn's calls, in any order. `running`: the bot is still on that turn. */
export interface TurnCalls { calls: readonly ToolActivityCall[]; running: boolean }

/** The sessions of a chat, from its turns, oldest first. */
export function gatherBrowseSessions(turns: readonly TurnCalls[]): BrowseSession[] {
  const sessions: { steps: BrowseStep[]; state: BrowseState }[] = [];
  for (const { calls, running } of turns) {
    if (!calls.some(isBrowseCall)) continue;
    const ordered = [...calls].sort(compareCalls);
    for (const call of ordered) {
      if (!isBrowseCall(call)) continue;
      const facts = factsOf(call);
      let session = sessions[sessions.length - 1];
      if (!session || startsAnother(session.steps, call, facts)) sessions.push(session = { steps: [], state: "ended" });
      session.steps.push({ ...facts, key: toolReaderKey(call), call, number: session.steps.length + 1 });
      session.state = running ? "live" : "ended";
    }
    const session = sessions[sessions.length - 1];
    if (running && !isBrowseCall(ordered[ordered.length - 1])) session.state = "idle";
  }
  return sessions.map(({ steps, state }, index) => {
    const last = steps[steps.length - 1];
    const closed = index < sessions.length - 1 || foundItClosed(last) || (last.action === "done" && !last.failed && !last.pending);
    const worked = lastWorked(steps);
    return { key: steps[0].key, steps, state: closed ? "ended" : state, handoff: !closed && worked?.action === "handoff" ? worked : null };
  });
}

const sameSession = (a: BrowseSession | undefined, b: BrowseSession): a is BrowseSession => !!a && a.key === b.key && a.state === b.state
  && a.handoff?.call === b.handoff?.call && a.steps.length === b.steps.length && a.steps.every((step, i) => step.call === b.steps[i].call);

/** Keeps what didn't change the same object, so a reply without a new step isn't drawn again. */
export function createBrowseReader(): (turns: readonly TurnCalls[]) => BrowseSessions {
  let last: BrowseSessions = { sessions: [], byCall: new Map() };
  return (turns) => {
    const sessions = gatherBrowseSessions(turns).map((session, i) => (sameSession(last.sessions[i], session) ? last.sessions[i] : session));
    if (sessions.length === last.sessions.length && sessions.every((session, i) => session === last.sessions[i])) return last;
    last = { sessions, byCall: new Map(sessions.flatMap((session) => session.steps.map((step) => [step.key, { session, step }] as const))) };
    return last;
  };
}

/**
 * What stands where a browse call was made. `card`: the session's card. `link`: a
 * way back to it, because something else came between. `own`: a page handed over in
 * a later reply keeps its ordinary card there, where the user is asked and a
 * notification lands. `hidden`: just a step of the card.
 */
export interface BrowsePlace { kind: "card" | "link" | "own" | "hidden"; session: BrowseSession; step: BrowseStep }

/** Places one turn's browse calls. A thought alone doesn't come between: it isn't an item. */
export function placeBrowseCalls(items: readonly TurnRenderItem[], { byCall }: BrowseSessions): Map<ToolActivityCall, BrowsePlace> {
  const places = new Map<ToolActivityCall, BrowsePlace>();
  /** The session the reader just saw, with nothing after it. */
  let seen: string | null = null;
  for (const item of items) {
    if (item.kind !== "toolrun") {
      if (item.kind !== "text" || item.text.trim()) seen = null;
      continue;
    }
    for (const { call } of item.calls) {
      const at = isBrowseCall(call) ? byCall.get(toolReaderKey(call)) : undefined;
      if (!at) { seen = null; continue; }
      const { session, step } = at;
      const kind: BrowsePlace["kind"] = step.key === session.key ? "card"
        : step.action === "handoff" && call.turnId !== session.steps[0].call.turnId ? "own"
        : seen === session.key ? "hidden" : "link";
      places.set(call, { kind, session, step });
      seen = kind === "own" ? null : session.key;
    }
  }
  return places;
}
