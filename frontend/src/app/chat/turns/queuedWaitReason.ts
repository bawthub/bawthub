/** Why a queued chat send is still waiting (TASK-1676).
 *
 * llm-bawt puts `wait_reason: {kind, gate}` on the queued receipt, the hydrate
 * rows and each QUEUED lifecycle event, and republishes the lifecycle when a
 * system gate opens, releases or lapses. A system hold is not the bot's turn,
 * so the label must not blame the bot for it. */

export type WaitReason =
  | { kind: "turn_running"; gate: null }
  | { kind: "system_hold"; gate: "quiesce" | "freeze" | "user_stop" | null };

/** Read the wire reason; anything malformed reads as unknown (null). */
export function parseWaitReason(raw: unknown): WaitReason | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, gate } = raw as Record<string, unknown>;
  if (kind === "turn_running") return { kind, gate: null };
  if (kind === "system_hold") {
    return { kind, gate: gate === "quiesce" || gate === "freeze" || gate === "user_stop" ? gate : null };
  }
  return null;
}

export function sameWaitReason(a: WaitReason | null, b: WaitReason | null): boolean {
  return a?.kind === b?.kind && a?.gate === b?.gate;
}

const STEER_REFUSAL_WHY: Record<string, string> = {
  steer_images_unsupported: "this run can't take images mid-turn",
  steer_unsupported_transport: "this bot can't take messages mid-turn",
  queued_send_ahead: "behind your earlier queued message",
};

/** The label of a message going into the running turn, the user's own or not. */
export const STEERING_LABEL = "Queued · delivers after current step";

/** The inline label. Unknown (an older app) keeps the turn wording. */
export function queuedLabel(reason: WaitReason | null, botName: string, operation?: string, steerRefusal?: string): string {
  if (reason?.kind === "system_hold") {
    if (reason.gate === "quiesce") return operation
      ? `Queued · ${operation} in progress · sends when it finishes`
      : "Held for a system restart · sends when it finishes";
    if (reason.gate === "freeze") return "Held · system is frozen";
    if (reason.gate === "user_stop") return "Held after Stop · sends when you resume";
    return "Held by the system · sends when it's released";
  }
  // TASK-3406: say why it couldn't go into the running turn.
  const why = steerRefusal ? STEER_REFUSAL_WHY[steerRefusal] : undefined;
  if (why) return `Queued · ${why} · sends when ${botName}'s turn ends`;
  return `Queued · sends when ${botName}'s turn ends`;
}

/** One label for neighbours that wait for the same thing (TASK-4268). */
export function queuedRunLabel(label: string, count: number): string {
  return count > 1 ? label.replace(/^(Queued|Held)/, (state) => `${count} ${state.toLowerCase()}`) : label;
}

/** TASK-1749: Send now forces the user's message past a system hold.
 * TASK-3718: behind the bot's own running turn it joins that turn instead, so
 * a queued message is never left with only Cancel. Only for the user's
 * own chat rows: a message from a bot or the system shows its label alone. */
export function canSendNow(reason: WaitReason | null, state: "queued" | "cancelling" | "cancelled" | "failed"): boolean {
  return state === "queued" && (reason?.kind === "system_hold" || reason?.kind === "turn_running");
}

/** The Send now control states what it costs. */
export function sendNowCopy(reason: WaitReason | null): { label: string; cost: string } {
  if (reason?.kind === "turn_running") {
    return { label: "Send now", cost: "Send now: add this to the running turn" };
  }
  const quiesce = reason?.kind === "system_hold" && reason.gate === "quiesce";
  return quiesce
    ? { label: "Send now · restart waits", cost: "Send now: the restart waits for this turn" }
    : { label: "Send now · runs during hold", cost: "Send now: this turn runs while the system is held" };
}
