import { useChatStore } from "../../chat/useChatStore";
import { useOrdinaryQueuedDeliveries } from "../../chat/turns/ordinaryQueuedDeliveries";
import { queuedLabel, type WaitReason } from "../../chat/turns/queuedWaitReason";
import type { ToolActivityCall } from "../../chat/activity/agentActivity";

/**
 * TASK-2976: what the assistant bot is really doing, read from the same app
 * stream state the full chat uses. The sheet shows this instead of a bare
 * "thinking": whether its question is queued behind another turn, what that
 * turn (or its own) is running, and the reply text when the queued turn
 * finally answers it.
 */
export interface AssistLive {
  /** The question is waiting in the bot's queue. */
  queued: boolean;
  waitReason: WaitReason | null;
  /** The bot is running a turn that isn't this question (another chat, a task). */
  busyElsewhere: boolean;
  /** This question's own turn has started on the server. */
  ownTurnActive: boolean;
  /** This question's turn finished on the server. */
  ownTurnDone: boolean;
  /** The tool the bot is running right now, if any (own turn first). */
  tool: string | null;
  /** Reply text for this question streamed over the app stream (queued turns). */
  replyText: string;
}

export interface AssistLiveInput {
  messageId: string | null;
  queuedEntry: { waitReason: WaitReason | null } | null;
  activeTurns: string[];
  turnToMessageId: Record<string, string>;
  completedTurns: string[];
  activityByMessageId: Record<string, ToolActivityCall[]>;
  partialResponse: string;
}

const idle: AssistLive = {
  queued: false, waitReason: null, busyElsewhere: false, ownTurnActive: false, ownTurnDone: false, tool: null, replyText: "",
};

function runningTool(calls: ToolActivityCall[] | undefined): string | null {
  if (!calls) return null;
  for (let i = calls.length - 1; i >= 0; i--) if (calls[i].status === "pending") return calls[i].name;
  return null;
}

export function deriveAssistLive(input: AssistLiveInput): AssistLive {
  const { messageId: own, activeTurns, turnToMessageId } = input;
  const ownTurns = own ? Object.keys(turnToMessageId).filter((t) => turnToMessageId[t] === own) : [];
  const otherActive = activeTurns.filter((t) => !ownTurns.includes(t));
  const ownTurnActive = activeTurns.some((t) => ownTurns.includes(t));
  const ownTurnDone = !ownTurnActive && ownTurns.some((t) => input.completedTurns.includes(t));
  const ownTool = own ? runningTool(input.activityByMessageId[own]) : null;
  const otherTool = otherActive
    .map((t) => runningTool(input.activityByMessageId[turnToMessageId[t] ?? t]))
    .find(Boolean) ?? null;
  if (!own) return { ...idle, busyElsewhere: otherActive.length > 0, tool: otherTool };
  return {
    queued: input.queuedEntry !== null && !ownTurnActive && !ownTurnDone,
    waitReason: input.queuedEntry?.waitReason ?? null,
    busyElsewhere: otherActive.length > 0,
    ownTurnActive,
    ownTurnDone,
    tool: ownTurnActive ? ownTool : otherTool,
    replyText: input.partialResponse,
  };
}

/** Plain words for a tool, short enough for the sheet's status line. */
export function toolPhrase(name: string): string {
  const bare = name.split("__").pop() || name;
  const known: Record<string, string> = {
    Bash: "running a command",
    Read: "reading files",
    Edit: "editing files",
    Write: "writing a file",
    Grep: "searching files",
    Glob: "searching files",
    WebSearch: "searching the web",
    web_search: "searching the web",
    WebFetch: "reading a web page",
    Agent: "working with a helper",
    Task: "working with a helper",
  };
  return known[bare] ?? `using ${bare.replace(/_/g, " ")}`;
}

/** The status line under the question while the sheet waits. */
export function assistLiveLine(live: AssistLive, name: string): string | null {
  if (live.queued) {
    if (live.waitReason?.kind === "system_hold") return queuedLabel(live.waitReason, name);
    const doing = live.tool ? `, ${toolPhrase(live.tool)}` : "";
    return live.busyElsewhere || live.waitReason?.kind === "turn_running"
      ? `${name} is finishing another turn${doing}. Yours is next.`
      : `Queued for ${name}. Yours is next.`;
  }
  if (live.ownTurnActive && live.tool) return `${name} is ${toolPhrase(live.tool)}…`;
  return null;
}

/** Live state for one bot and this sheet's question, from the shared stores. */
export function useAssistLive(botId: string | null, messageId: string | null): AssistLive {
  // A failed entry (TASK-3484) is not waiting to send.
  const queuedEntry = useOrdinaryQueuedDeliveries((s) => {
    const entry = messageId ? s.messages[messageId] : undefined;
    return entry && entry.state !== "failed" ? entry : null;
  });
  const activeTurns = useChatStore((s) => (botId ? s.activeTurnsByBot[botId] : undefined));
  const bot = useChatStore((s) => (botId ? s.bots[botId] : undefined));
  const completions = useChatStore((s) => s.turnCompletions);
  if (!botId) return idle;
  const prefix = `${botId}:`;
  const completedTurns = Object.keys(completions).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  return deriveAssistLive({
    messageId,
    queuedEntry,
    activeTurns: activeTurns ?? [],
    turnToMessageId: bot?.turnToMessageId ?? {},
    completedTurns,
    activityByMessageId: bot?.activityByMessageId ?? {},
    partialResponse: (messageId && bot?.partialResponseByUserMsgId[messageId]) || "",
  });
}
