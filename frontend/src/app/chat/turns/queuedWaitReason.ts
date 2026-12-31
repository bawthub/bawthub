/** Why a queued chat send is still waiting (TASK-1676).
 *
 * llm-bawt puts `wait_reason: {kind, gate}` on the queued receipt, the hydrate
 * rows and each QUEUED lifecycle event, and republishes the lifecycle when a
 * system gate opens, releases or lapses, or the user's live call starts or stops
 * holding the bot's queue (TASK-4824). Neither hold is the bot's turn, so the
 * label must not blame the bot for it. */

export type WaitReason =
  | { kind: "turn_running" | "live_call"; gate: null }
  | { kind: "system_hold"; gate: "quiesce" | "freeze" | "user_stop" | null };

/** Read the wire reason; anything malformed reads as unknown (null). */
export function parseWaitReason(raw: unknown): WaitReason | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, gate } = raw as Record<string, unknown>;
  if (kind === "turn_running" || kind === "live_call") return { kind, gate: null };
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

/** The label of the user's message going into the running turn. */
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
  if (reason?.kind === "live_call") return "Queued · sends when your call goes quiet";
  // TASK-3406: say why it couldn't go into the running turn.
  const why = steerRefusal ? STEER_REFUSAL_WHY[steerRefusal] : undefined;
  if (why) return `Queued · ${why} · sends when ${botName}'s turn ends`;
  return `Queued · sends when ${botName}'s turn ends`;
}

/** When a message in the queue dock goes, in a few words (TASK-5029). */
export function queueTiming(reason: WaitReason | null, { steering, busy, operation }: { steering: boolean; busy: boolean; operation?: string }): string {
  if (steering) return "After current step";
  if (reason?.kind === "live_call") return "When call is quiet";
  if (reason?.kind === "system_hold") {
    if (reason.gate === "user_stop") return "Paused after Stop";
    if (reason.gate === "quiesce") return `After ${operation ?? "restart"}`;
    return reason.gate === "freeze" ? "System frozen" : "Held by the system";
  }
  return reason || busy ? "After current turn" : "Waiting to start";
}

/** What Send now says and costs. Without a system hold it joins the bot's running
 * turn (TASK-3718) or starts one, so it promises neither. Past a hold it goes
 * anyway (TASK-1749), which only the user's own message may. */
export function sendNowCopy(reason: WaitReason | null): { label: string; cost?: string } {
  if (reason?.kind !== "system_hold") return { label: "Send now" };
  return reason.gate === "quiesce"
    ? { label: "Send now · restart waits", cost: "Send now: the restart waits for this turn" }
    : { label: "Send now · runs during hold", cost: "Send now: this turn runs while the system is held" };
}
