/** Why a queued chat send is still waiting (TASK-1676).
 *
 * llm-bawt puts `wait_reason: {kind, gate}` on the queued receipt, the hydrate
 * rows and each QUEUED lifecycle event, and republishes the lifecycle when a
 * system gate opens, releases or lapses. A system hold is not the bot's turn,
 * so the label must not blame the bot for it. */

export type WaitReason =
  | { kind: "turn_running"; gate: null }
  | { kind: "system_hold"; gate: "quiesce" | "freeze" | null };

/** Read the wire reason; anything malformed reads as unknown (null). */
export function parseWaitReason(raw: unknown): WaitReason | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, gate } = raw as Record<string, unknown>;
  if (kind === "turn_running") return { kind, gate: null };
  if (kind === "system_hold") {
    return { kind, gate: gate === "quiesce" || gate === "freeze" ? gate : null };
  }
  return null;
}

export function sameWaitReason(a: WaitReason | null, b: WaitReason | null): boolean {
  return a?.kind === b?.kind && a?.gate === b?.gate;
}

/** The inline label. Unknown (an older app) keeps the turn wording. */
export function queuedLabel(reason: WaitReason | null, botName: string, operation?: string): string {
  if (reason?.kind === "system_hold") {
    if (reason.gate === "quiesce") return operation
      ? `Queued · ${operation} in progress · sends when it finishes`
      : "Held for a system restart · sends when it finishes";
    if (reason.gate === "freeze") return "Held · system is frozen";
    return "Held by the system · sends when it's released";
  }
  return `Queued · sends when ${botName}'s turn ends`;
}

/** TASK-1749: Send now is offered only while a system hold (not the bot's own
 * turn) keeps the user's message. This store only holds the user's own chat
 * rows; bot deliveries, schedules and callbacks never reach it. */
export function canSendNow(reason: WaitReason | null, state: "queued" | "cancelling"): boolean {
  return state === "queued" && reason?.kind === "system_hold";
}

/** The Send now control states what it costs. */
export function sendNowCopy(reason: WaitReason | null): { label: string; cost: string } {
  const quiesce = reason?.kind === "system_hold" && reason.gate === "quiesce";
  return quiesce
    ? { label: "Send now · restart waits", cost: "Send now: the restart waits for this turn" }
    : { label: "Send now · runs during hold", cost: "Send now: this turn runs while the system is held" };
}
