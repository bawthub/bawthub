import type { ToolActivityCall } from "./activity/agentActivity";
import { buildResponseScope, type ResponseScope } from "./activity/llmResponses";
import { AGENT_TOOL_NAMES } from "./agentDock/useAgentDock";
import { buildParts } from "./interleave";
import type { TurnInterrupt } from "./interruptTimeline";
import type { Message } from "./messageTypes";
import { insertNarration } from "./narrator/narrationParts";
import type { CompactionMarker } from "./status/inlineCompaction";
import { isAskUserQuestionCall, toolReaderKey } from "./toolIdentity";

export type TurnRunCall = { call: ToolActivityCall; key: string };

export type TurnRenderItem =
  | { kind: "text"; text: string; start: number }
  | { kind: "toolrun"; calls: TurnRunCall[]; start: number }
  /** An AskUserQuestion, anchored at its own chronological slot. It breaks
   *  tool runs so the question reads in timeline order, never inside a card grid. */
  | { kind: "question"; call: ToolActivityCall; key: string; start: number }
  /** The completion report for a group of consecutively spawned sub-agents,
   *  anchored right after them so the turn keeps streaming BELOW it. It breaks
   *  the tool run like a question does. */
  | { kind: "agentReport"; calls: ToolActivityCall[]; key: string; start: number }
  | { kind: "interrupt"; interrupt: TurnInterrupt; start: number }
  /** A compaction, at the point in the reply where it happened. */
  | { kind: "compaction"; compaction: CompactionMarker; start: number }
  /** What Narrator said there on a call: about the reply, never part of it. */
  | { kind: "narration"; lines: Message[]; start: number };

export interface TurnModel {
  items: TurnRenderItem[];
  childrenByParent: Map<string, ToolActivityCall[]>;
  /** TASK-2110: LLM-response boundaries of the turn's top-level calls.
   *  Always set by buildTurnModel; absent on hand-built models (no dividers). */
  responseScope?: ResponseScope;
}

/**
 * Normalize one assistant turn into the ordered model every renderer consumes.
 * Full chat renders the entire model as a transcript; compact surfaces page
 * through the same items. Tool nesting and text-offset slicing live here once.
 */
export function buildTurnModel({
  content,
  calls,
  streaming,
  botId,
  interrupts = [],
  compactions = [],
  narration = [],
}: {
  content: string;
  calls: ToolActivityCall[];
  streaming: boolean;
  botId?: string | null;
  interrupts?: TurnInterrupt[];
  compactions?: readonly CompactionMarker[];
  narration?: readonly Message[];
}): TurnModel {
  const childrenByParent = new Map<string, ToolActivityCall[]>();
  let topLevelCalls = calls;
  const cardToolUseIds = new Set(calls.map((call) => call.toolUseId).filter(Boolean) as string[]);
  const nestable = (call: ToolActivityCall) =>
    !!call.parentToolUseId && cardToolUseIds.has(call.parentToolUseId);

  if (calls.some(nestable)) {
    topLevelCalls = [];
    for (const call of calls) {
      if (!nestable(call)) {
        topLevelCalls.push(call);
        continue;
      }
      const children = childrenByParent.get(call.parentToolUseId!) ?? [];
      children.push(call);
      childrenByParent.set(call.parentToolUseId!, children);
    }
  }

  const steps = buildParts(content, topLevelCalls, { streaming }, interrupts, compactions);
  const parts = narration.length ? insertNarration(steps, content, narration) : steps;
  const items: TurnRenderItem[] = [];
  let textStart = 0;
  const usedKeys = new Map<string, number>();
  // Consecutive agent spawns (parallel agents) share one report. Agent rows are
  // tied to the bot's dock state, so bot-less callers get no report.
  let agentGroup: ToolActivityCall[] = [];
  const flushAgentGroup = () => {
    if (agentGroup.length === 0) return;
    items.push({
      kind: "agentReport",
      calls: agentGroup,
      key: `agent-report:${toolReaderKey(agentGroup[0])}`,
      start: textStart,
    });
    agentGroup = [];
  };

  for (const part of parts) {
    const isAgentSpawn = !!botId && part.type === "tool" && AGENT_TOOL_NAMES.has(part.call.name);
    if (!isAgentSpawn) flushAgentGroup();
    if (part.type === "text") {
      items.push({ kind: "text", text: part.text, start: textStart });
      textStart += part.text.length;
      continue;
    }
    if (part.type === "interrupt") {
      items.push({ kind: "interrupt", interrupt: part.interrupt, start: textStart });
      continue;
    }
    if (part.type === "compaction") {
      items.push({ kind: "compaction", compaction: part.compaction, start: textStart });
      continue;
    }
    if (part.type === "narration") {
      items.push({ kind: "narration", lines: part.lines, start: textStart });
      continue;
    }

    // Render identity must survive the live → catch-up → history handoff, so
    // key by the stable tool id, never the source-specific `call.key`.
    const base = toolReaderKey(part.call);
    const seen = usedKeys.get(base) ?? 0;
    usedKeys.set(base, seen + 1);
    const key = seen === 0 ? base : `${base}#${seen}`;
    if (isAskUserQuestionCall(part.call)) {
      items.push({ kind: "question", call: part.call, key, start: textStart });
      continue;
    }
    const last = items[items.length - 1];
    if (last?.kind === "toolrun") {
      last.calls.push({ call: part.call, key });
    } else {
      items.push({ kind: "toolrun", calls: [{ call: part.call, key }], start: textStart });
    }
    if (isAgentSpawn) agentGroup.push(part.call);
  }
  flushAgentGroup();

  return { items, childrenByParent, responseScope: buildResponseScope(topLevelCalls) };
}

/**
 * Whether the bot lane continues past the turn's last rendered item. Two reasons
 * share ONE trailing shell: a live turn ending on a steer or a finished
 * compaction resumes beneath it (a running one shows its own progress), and
 * reasoning not yet attached to a text bubble rides in that same shell. Deciding
 * both here as a single boolean is what keeps a steer followed by thinking from
 * drawing two typing bubbles.
 */
export function needsTrailingShell({
  streaming,
  items,
  hasTrailingThought,
}: {
  streaming: boolean;
  items: readonly TurnRenderItem[];
  hasTrailingThought: boolean;
}): boolean {
  const last = items[items.length - 1];
  return hasTrailingThought || (streaming && (last?.kind === "interrupt" ||
    (last?.kind === "compaction" && last.compaction.state !== "compacting")));
}
