/**
 * The composer chip's status for `bh chat` (TASK-4938). A terminal has no store:
 * this reads the same turn events and asks composerTurnStatus for the words, so
 * the two can't say different things. deploy/bh-turn-status.cjs is built from this
 * file: after changing it, or anything it imports, run
 * `node scripts/build-bh-turn-status.mjs`.
 */
import type { ToolActivityCall } from "../activity/agentActivity";
import { formatTurnElapsed } from "../composerStatusFormat";
import type { TurnActivity } from "../reasoning/turnActivity";
import { isAskUserQuestionCall } from "../toolIdentity";
import type {
  ReasoningDeltaEvent, TextDeltaEvent, ToolApprovalRequiredEvent, ToolAwaitResultEvent, ToolEndEvent,
  ToolExecutingEvent, ToolStartEvent, ToolWithdrawnEvent, UpstreamStatusEvent,
} from "../unifiedEventTypes";
import { composerTurnStatus, type ComposerTurnTone } from "./composerTurnStatus";
import type { LiveUpstreamStatus } from "./liveUpstreamStatus";
import { upstreamPhase } from "./upstreamPhase";

/** Events that end a wait or a turn; only their ids matter here. */
interface EndEvent {
  _type: "turn_complete" | "approval_resolved" | "tool_await_resolved" | "question_answered";
  turn_id?: string | null;
  request_id?: string;
  tool_use_id?: string | null;
  question_id?: string;
}

export type TerminalTurnEvent =
  | ToolStartEvent | ToolExecutingEvent | ToolEndEvent | ToolWithdrawnEvent | UpstreamStatusEvent | TextDeltaEvent | ReasoningDeltaEvent
  | ToolApprovalRequiredEvent | ToolAwaitResultEvent | EndEvent;

interface Turn {
  messageId?: string | null;
  calls: ToolActivityCall[];
  phase: LiveUpstreamStatus | null;
  /** What the turn waits on the user for, by the id its answer names. */
  waits: Map<string, NonNullable<TurnActivity["waiting"]>>;
  thought: boolean;
  writing: boolean;
}

export interface TerminalTurnStatus {
  label: string;
  shortLabel?: string;
  tone: ComposerTurnTone;
  /** How long this status has lasted, once it has for 2 seconds. */
  elapsed: string;
}

export function trackTurnStatus() {
  /** Running turns, the one heard from last at the end. */
  const turns = new Map<string, Turn>();
  const ended = new Set<string>();
  let messageId: string | undefined;
  let shown = { key: "", from: 0 };

  const turnFor = (id: string, trigger?: string | null): Turn => {
    const turn: Turn = turns.get(id) ?? { calls: [], phase: null, waits: new Map(), thought: false, writing: false };
    turn.messageId ??= trigger;
    turns.delete(id);
    turns.set(id, turn);
    return turn;
  };

  const onTool = (turn: Turn, event: ToolStartEvent | ToolExecutingEvent | ToolEndEvent | ToolWithdrawnEvent) => {
    const at = turn.calls.findIndex((call) => event.tool_use_id && call.toolUseId ? call.toolUseId === event.tool_use_id : call.callId === event.call_id);
    const call = turn.calls[at];
    if (event.event === "tool_withdrawn") {
      if (call?.argsSeq !== undefined) turn.calls.splice(at, 1);
      return;
    }
    const when = new Date(event.ts * 1000).toISOString();
    if (event.event === "tool_executing") {
      if (call && !call.executingAt) turn.calls[at] = { ...call, executingAt: when };
      return;
    }
    if (event.event === "tool_end") {
      if (call) turn.calls[at] = { ...call, status: "completed", error: event.is_error ?? false };
      return;
    }
    const argsSeq = event.pending ? Number(event.args_seq ?? 0) : undefined;
    // A late draft never replaces the finished arguments or a newer draft.
    if (call && argsSeq !== undefined && (call.argsSeq === undefined || argsSeq <= call.argsSeq)) return;
    const next: ToolActivityCall = {
      key: event.call_id, callId: event.call_id, toolUseId: event.tool_use_id ?? undefined,
      parentToolUseId: event.parent_tool_use_id ?? undefined,
      turnId: event.turn_id, messageId: event.trigger_message_id ?? "", createdAt: when,
      index: turn.calls.length, iteration: event.iteration, name: event.tool_name, arguments: event.arguments,
      result: null, status: "pending", argsSeq, execTracked: event.exec_tracked,
    };
    if (call) turn.calls[at] = { ...next, key: call.key, index: call.index, createdAt: call.createdAt, executingAt: call.executingAt };
    else turn.calls.push(next);
  };

  return {
    /** The message whose reply is awaited: its own turn goes before any other. */
    follow(id: string | undefined): void { messageId = id; },

    feed(event: TerminalTurnEvent): void {
      if (event._type === "approval_resolved" || event._type === "tool_await_resolved" || event._type === "question_answered") {
        const ids = [event.request_id, event.tool_use_id, event.question_id];
        for (const turn of turns.values()) for (const id of ids) if (id) turn.waits.delete(id);
        return;
      }
      if (!event.turn_id || ended.has(event.turn_id)) return;
      if (event._type === "turn_complete") {
        ended.add(event.turn_id);
        turns.delete(event.turn_id);
        return;
      }
      const turn = turnFor(event.turn_id, (event as { trigger_message_id?: string | null }).trigger_message_id);
      switch (event._type) {
        case "tool_event": return onTool(turn, event);
        case "upstream_status": {
          const phase = upstreamPhase(event, turn.phase);
          if (phase !== undefined) turn.phase = phase && { ...phase, userMessageId: event.trigger_message_id ?? "" };
          return;
        }
        case "text_delta": turn.writing = true; return;
        case "reasoning_delta": turn.thought = true; return;
        case "tool_approval_required": turn.waits.set(event.request_id, "approval"); return;
        case "tool_await_result": turn.waits.set(event.tool_use_id, "question"); return;
      }
    },

    /** Null until something is known about a running turn. */
    current(now: number): TerminalTurnStatus | null {
      const running = [...turns.values()];
      const turn = (messageId && running.find((item) => item.messageId === messageId)) || running.at(-1);
      if (!turn) return null;
      const waits = [...turn.waits.values()];
      const status = composerTurnStatus({
        activity: {
          parts: turn.thought ? [{ kind: "reasoning", key: "reasoning", text: "", offset: null }] : [],
          ordered: false,
          calls: turn.calls.filter((call) => !isAskUserQuestionCall(call)),
          waiting: waits.includes("approval") ? "approval" : waits[0],
        },
        phase: turn.phase, writing: turn.writing, now,
      });
      if (status.key !== shown.key) shown = { key: status.key, from: now };
      const lasted = now - (status.since ?? shown.from);
      return {
        label: status.label, shortLabel: status.shortLabel, tone: status.tone,
        elapsed: lasted >= 2000 ? formatTurnElapsed(lasted) : "",
      };
    },
  };
}
