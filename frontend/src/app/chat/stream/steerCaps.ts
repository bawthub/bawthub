/**
 * What a run can do with a steer (llm-bawt TASK-1243 `steer_capabilities`).
 *
 * `next` queues a message for the run's next model step; without it the run
 * cannot be steered and a message waits until the turn ends. `now` interrupts
 * the current step; `escalate` and `cancel_queued` act on a queued `next`.
 *
 * llm-bawt reports these on `/v1/bots` (what a new run of the bot would bind,
 * a hint) and on in-flight `/v1/turn-logs` rows (the run's own pinned value,
 * which decides).
 */
import type { SteerPriority } from "./steerRequest";

export type SteerCapability = "next" | "now" | "escalate" | "cancel_queued" | "images";
export type SteerCaps = ReadonlySet<SteerCapability>;

const KNOWN: ReadonlySet<string> = new Set<SteerCapability>(["next", "now", "escalate", "cancel_queued", "images"]);
const NONE: SteerCaps = new Set();
// What a pre-caps claude-code run could do: never images (TASK-774).
const ALL: SteerCaps = new Set<SteerCapability>(["next", "now", "escalate", "cancel_queued"]);

/**
 * Known names in a reported value. `null` = the field is absent: an llm-bawt
 * from before TASK-1243 P4, so the caller falls back to {@link legacySteerCaps}.
 */
export function parseSteerCaps(raw: unknown): SteerCaps | null {
  if (!Array.isArray(raw)) return null;
  return new Set(raw.filter((name): name is SteerCapability => typeof name === "string" && KNOWN.has(name)));
}

// Before llm-bawt reported capabilities only its claude-code backend could
// steer, with every capability. This is the backend's product name, not
// deployment data. Remove once every supported llm-bawt reports caps.
const LEGACY_STEERABLE_BACKEND = "claude-code";

export function legacySteerCaps(agentBackend: string | null | undefined): SteerCaps {
  return agentBackend?.trim().toLowerCase() === LEGACY_STEERABLE_BACKEND ? ALL : NONE;
}

/** Reported caps, else what an older llm-bawt implied for the backend. */
export function resolveSteerCaps(raw: unknown, agentBackend: string | null | undefined): SteerCaps {
  return parseSteerCaps(raw) ?? legacySteerCaps(agentBackend);
}

/**
 * llm-bawt's refusal code for asking `priority` (default `next`) of a run
 * with `caps` (`agent_bridge.steer_contract`), or null when the run takes it.
 */
export function steerRefusalCode(caps: SteerCaps, priority: SteerPriority = "next"): string | null {
  if (!caps.has("next")) return "steer_unsupported_transport";
  return caps.has(priority) ? null : "steer_priority_unsupported";
}

/**
 * The refusal for steering a run: its own reported caps decide; `fallback`
 * (the bot's caps hint) applies only when the run reports none (older
 * llm-bawt). Neither known → null, and the steer is tried.
 */
export function runSteerRefusal(
  runCaps: SteerCaps | null,
  fallback: SteerCaps | null | undefined,
  priority: SteerPriority = "next",
  withImages = false,
): string | null {
  const caps = runCaps ?? fallback;
  if (!caps) return null;
  const refusal = steerRefusalCode(caps, priority);
  // TASK-774: images ride only a run pinned with `images`.
  return refusal ?? (withImages && !caps.has("images") ? "steer_images_unsupported" : null);
}

/** What the composer's submit does now: steer the running turn, queue behind it, or send. */
export type ComposerSubmitMode = "send" | "steer" | "queue";

/**
 * The composer's mode from the bot's caps hint and its open turns. The hint
 * only picks the label and path; the send re-checks the run's own caps.
 * Several open turns are ambiguous to steer, so they keep the plain send.
 */
export function composerSubmitMode(
  { isAgentBot, canSteer, activeTurnCount }: { isAgentBot: boolean; canSteer: boolean; activeTurnCount: number },
): ComposerSubmitMode {
  if (!isAgentBot || activeTurnCount === 0) return "send";
  if (!canSteer) return "queue";
  return activeTurnCount === 1 ? "steer" : "send";
}

const REFUSAL_TEXT: Record<string, string> = {
  steer_unsupported_transport: "this bot's turn can't take messages until it ends",
  steer_priority_unsupported: "this bot's turn can't be interrupted",
};

/** Plain words for a capability refusal code; any other detail unchanged. */
export function describeSteerRefusal(detail: string): string {
  return REFUSAL_TEXT[detail] ?? detail;
}
