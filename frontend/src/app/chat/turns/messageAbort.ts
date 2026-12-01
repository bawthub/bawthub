/** The per-message Stop on a user message still waiting for its reply
 * (TASK-1232 S1).
 *
 * A message whose agent turn is known stops exactly that turn, and its button
 * is pending only while that turn's Stop is in flight, so a second in-flight
 * turn of the same bot stays stoppable from its own message. A message whose
 * turn is not known yet falls back to the bot-wide Stop and follows the bot's
 * pending state. Non-agent bots cancel the local stream. */
export interface MessageAbort {
  onAbort: () => void;
  /** Turn whose in-flight Stop marks the button pending; null follows the bot. */
  stopTurnId: string | null;
}

/** The pending agent turn started by ``messageId`` (turn id → user message id). */
export function turnForMessage(pendingTurns: ReadonlyMap<string, string>, messageId: string): string | null {
  for (const [turnId, userMessageId] of pendingTurns) {
    if (userMessageId === messageId) return turnId;
  }
  return null;
}

type AbortTurn = (turnId: string) => void | Promise<void>;
type AbortAgent = () => void | Promise<void>;

// One closure per (handler, turn): a fresh closure per render would re-render
// the memoized pending row on every streamed token (TASK-1339). Weakly keyed
// by the handler, so a new handler identity (bot switch) starts a new cache.
const turnStops = new WeakMap<AbortTurn, Map<string, () => void>>();
const agentStops = new WeakMap<AbortAgent, () => void>();

function stopTurnHandler(abortTurn: AbortTurn, turnId: string): () => void {
  let byTurn = turnStops.get(abortTurn);
  if (!byTurn) turnStops.set(abortTurn, byTurn = new Map());
  let handler = byTurn.get(turnId);
  if (!handler) byTurn.set(turnId, handler = () => { void abortTurn(turnId); });
  return handler;
}

function stopAgentHandler(abortAgent: AbortAgent): () => void {
  let handler = agentStops.get(abortAgent);
  if (!handler) agentStops.set(abortAgent, handler = () => { void abortAgent(); });
  return handler;
}

/** `onAbort` keeps its identity while the handlers and the target turn do;
 *  pass a stable `cancelStream` for the non-agent case. */
export function messageAbort({ messageId, pendingTurns, isAgentBot, abortTurn, abortAgent, cancelStream }: {
  messageId: string | undefined;
  pendingTurns: ReadonlyMap<string, string>;
  isAgentBot: boolean;
  abortTurn: AbortTurn;
  abortAgent: AbortAgent;
  cancelStream: () => void;
}): MessageAbort {
  if (!isAgentBot) return { onAbort: cancelStream, stopTurnId: null };
  const turnId = messageId ? turnForMessage(pendingTurns, messageId) : null;
  if (turnId) return { onAbort: stopTurnHandler(abortTurn, turnId), stopTurnId: turnId };
  return { onAbort: stopAgentHandler(abortAgent), stopTurnId: null };
}
