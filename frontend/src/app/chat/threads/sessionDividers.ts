import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { isHiddenPrompt } from "../hiddenPrompt";
import type { Message } from "../messageTypes";
import { liveMessageSession, useMessageSessions } from "./messageSessions";

export interface DividerRow {
  /** The row's own key, the same while its reply is written and once it is saved. */
  key: string;
  message: Message;
  /** Side chat rows mark their own start and end, so they never divide Main (TASK-3888). */
  side?: boolean;
  /** Waiting below the list, where no divider is drawn. */
  held?: boolean;
}

/** What a drawn row was given: the session that starts there, and the row it was compared with. */
interface Decision {
  after: string | null;
  starts: string | null;
  /** Drawn before its session was known (or outside the list), so its divider waits until it is off screen. */
  late: boolean;
}
export type DividerDecisions = Map<string, Decision>;

/** Rows the timeline never shows as chat content; they neither divide nor break. */
function isTransparent(message: Message): boolean {
  return Boolean(message.localNotice) || isHiddenPrompt(message);
}

/**
 * TASK-3114: the `/new` prompt closes the old conversation; the session it
 * starts begins at its reply. Mirrors the backend's leading-token rule.
 */
function isResetCommand(message: Message): boolean {
  return message.role === "user" && message.content.trim().split(/\s+/)[0] === "/new";
}

/**
 * TASK-2749: one rule. A divider goes before a row whose known stored session
 * differs from the last known one above it, and the first loaded row never gets
 * one. An assistant row with no session of its own uses its exact prompt's,
 * since a turn's prompt and reply are stored together, and a prompt its reply's.
 *
 * TASK-4951: a divider that comes or goes moves the chat under the reader, so a
 * row keeps what it was `drawn` with. When a session learned later makes that
 * wrong, the right answer goes in `waiting` until nobody can see it change. Each
 * group there changes together: a row whose own session came late, and the rows
 * below it that were compared without it. A row is otherwise only decided again
 * when the row above it changes, as when older messages load.
 *
 * `starts` holds, per row, the session that starts there, else null. It is ""
 * for a `/new` reply whose session isn't known yet.
 */
export function sessionDividers(
  rows: readonly DividerRow[],
  liveSession: (message: Message) => string | undefined = () => undefined,
  drawn: ReadonlyMap<string, Decision> = new Map(),
): { starts: (string | null)[]; decisions: DividerDecisions; waiting: DividerDecisions[] } {
  const own = (message: Message) => message.sessionId || liveSession(message) || undefined;
  const byId = new Map<string, Message>();
  const answeredIn = new Map<string, string>();
  for (const { message } of rows) {
    if (message.id) byId.set(message.id, message);
    const session = message.role === "assistant" && message.replyToMessageId ? own(message) : undefined;
    if (session) answeredIn.set(message.replyToMessageId!, session);
  }

  const decisions: DividerDecisions = new Map();
  const waiting: DividerDecisions[] = [];
  let previous: string | null = null;
  let after: string | null = null;
  const starts = rows.map(({ key, message, side, held }) => {
    // A /new prompt is stored in the session it starts, but reads as the last
    // row of the one it ends: it neither divides nor moves the comparison.
    if (isTransparent(message) || isResetCommand(message) || side) return null;
    const prompt = message.role === "assistant" && message.replyToMessageId ? byId.get(message.replyToMessageId) : undefined;
    const session = own(message) ?? (prompt ? own(prompt) : answeredIn.get(message.id ?? ""));
    // Its reply is drawn before the new session is known, but does start one.
    const opensNew = !session && !!prompt && isResetCommand(prompt);
    const was = drawn.get(key);
    const right = (session || opensNew) && previous !== null && previous !== session ? session ?? "" : null;

    let decision: Decision;
    if (was?.late || held || (!session && !opensNew)) decision = { after, starts: null, late: true };
    else if (was && was.after === after) decision = was.starts === "" && session ? { ...was, starts: session } : was;
    else decision = { after, starts: right, late: false };

    decisions.set(key, decision);
    if (!held && decision.starts !== right) {
      if (decision.late || !waiting.length) waiting.push(new Map());
      waiting.at(-1)!.set(key, { after, starts: right, late: false });
    }
    after = key;
    if (session) previous = session;
    return decision.starts;
  });
  return { starts, decisions, waiting };
}

/** What the rows of one open chat were drawn with; another chat starts afresh. */
function dividerMemory() {
  let open: string | null = null;
  let drawn: DividerDecisions = new Map();
  return {
    drawnIn: (chat: string) => (chat === open ? drawn : undefined),
    keep: (chat: string, decisions: DividerDecisions) => {
      if (chat !== open) { open = chat; drawn = new Map(); }
      for (const [key, decision] of decisions) drawn.set(key, decision);
    },
  };
}

/**
 * The dividers of the open chat, which keeps what each of its rows was drawn
 * with. Call `placeWaiting` after each paint: dividers that a late session made
 * wrong are put right once every row they touch is out of sight.
 */
export function useSessionDividers(botId: string, sessionId: string | null, rows: readonly DividerRow[]) {
  const chat = `${botId}|${sessionId ?? ""}`;
  const live = useMessageSessions((store) => store.byKey);
  const [memory] = useState(dividerMemory);
  const [placed, setPlaced] = useState(0);
  const { starts, decisions, waiting } = useMemo(
    // `placed` is read through the memory it changed.
    () => (void placed, sessionDividers(rows, (message) => liveMessageSession(live, botId, message.id), memory.drawnIn(chat))),
    [rows, live, botId, memory, chat, placed],
  );
  useLayoutEffect(() => memory.keep(chat, decisions), [memory, chat, decisions]);
  const placeWaiting = useCallback((pane: HTMLElement | null) => {
    if (!pane || !waiting.length) return;
    const view = pane.getBoundingClientRect();
    const outOfSight = (key: string) => {
      const row = pane.querySelector(`[data-msg-key="${CSS.escape(key)}"]`)?.getBoundingClientRect();
      return !row || row.bottom <= view.top || row.top >= view.bottom;
    };
    const ready = waiting.filter((group) => [...group.keys()].every(outOfSight));
    if (!ready.length) return;
    for (const group of ready) memory.keep(chat, group);
    setPlaced((count) => count + 1);
  }, [memory, chat, waiting]);
  return { starts, placeWaiting };
}
