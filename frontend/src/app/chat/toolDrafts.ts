import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ToolActivityCall } from "./activity/agentActivity";

/**
 * TASK-3759: what the model has written so far of a tool call's arguments.
 *
 * The first draft creates the call's row in the chat store, and one that changes
 * a short argument (a description, a path, an agent's name) updates it, because
 * the composer status and the agent dock read those from the row. The rest only
 * grow a long text, about ten times a second with the whole text so far, and live
 * here instead: a write to the chat store re-renders the transcript, the turn and
 * everything derived from the activity map, while only this call's card shows
 * the new text. Cards are told at most once per animation frame, so drafts that
 * pile up while the page is busy collapse into the newest one. The real start
 * puts the full arguments on the row and drops the draft.
 */
interface Draft { seq: number; args: Record<string, unknown> }

/** A real start drops its entry. A call stopped mid-draft keeps its own (at most
 *  32k characters) until the page goes: it is the only copy of the text the card
 *  shows, and its seq is what rejects a replayed older draft. */
const drafts = new Map<string, Draft>();
const listeners = new Map<string, Set<() => void>>();
const changed = new Set<string>();
let frame = 0;

function notify(): void {
  frame = 0;
  const calls = [...changed];
  changed.clear();
  for (const callId of calls) listeners.get(callId)?.forEach((listener) => listener());
}

const SHORT_ARG_CHARS = 200;

/** Did anything but a long text change? Then the row itself needs the draft. A
 *  new argument counts at any length: it means the one before it is whole. */
export function shortArgsChanged(from: unknown, to: Record<string, unknown>): boolean {
  const before = (from && typeof from === "object" ? from : {}) as Record<string, unknown>;
  const text = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value) ?? "";
  return Object.entries(to).some(([key, value]) => {
    if (!(key in before)) return true;
    const now = text(value);
    return now.length <= SHORT_ARG_CHARS && now !== text(before[key]);
  });
}

/** Keep the newest draft of a call whose row already exists. */
export function refillToolDraft(callId: string, seq: number, args: Record<string, unknown>): void {
  if ((drafts.get(callId)?.seq ?? -1) >= seq) return;
  drafts.set(callId, { seq, args });
  if (!listeners.has(callId)) return;
  changed.add(callId);
  if (typeof requestAnimationFrame !== "function") notify();
  else if (!frame) frame = requestAnimationFrame(notify);
}

/** The full arguments are on the row now. */
export function dropToolDraft(callId: string): void {
  drafts.delete(callId);
}

/** The call with the newest arguments written so far (itself once final). */
export function withToolDraft(call: ToolActivityCall, draft = call.callId ? drafts.get(call.callId) : undefined): ToolActivityCall {
  return draft && call.argsSeq != null && draft.seq > call.argsSeq
    ? { ...call, arguments: draft.args, argsSeq: draft.seq } : call;
}

/** `withToolDraft` for the card that shows the call; only it re-renders. */
export function useToolDraft(call: ToolActivityCall): ToolActivityCall {
  const callId = call.argsSeq != null ? call.callId : undefined;
  const subscribe = useCallback((listener: () => void) => {
    if (!callId) return () => {};
    const own = listeners.get(callId) ?? new Set();
    listeners.set(callId, own.add(listener));
    return () => {
      own.delete(listener);
      if (!own.size) listeners.delete(callId);
    };
  }, [callId]);
  const read = () => (callId ? drafts.get(callId) : undefined);
  const draft = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => withToolDraft(call, draft), [call, draft]);
}
