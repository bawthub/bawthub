/**
 * The system freeze and hold (TASK-1233), shared by the client and the Hono server.
 *
 * llm-bawt refuses an agent admission while an operator freeze or a quiesce
 * hold covers it: `system_frozen` (HTTP 503) or `system_held` (HTTP 409). The
 * refusal reaches BawtHub as text in one of three shapes:
 *
 *   HTTP body      {"detail":"system_frozen: <reason> (until <iso>)"}
 *   in-band chat   service.warning "request_failed: system_frozen: <reason> (until <iso>)"
 *   steer          the same detail with status 503/409
 *
 * A refusal is a state, not an error: chat shows a plain notice for it, with
 * no ❌ and no retry button, and the message is not delivered.
 *
 * The freeze API types are the BawtHub shape (`/api/system/freeze`); the
 * server maps llm-bawt's `/v1/admin/gates` onto them.
 */

import { chatRouteBot } from "@/lib/botRoute";

export type GateRefusalCode = "system_frozen" | "system_held";

export interface GateRefusal {
  code: GateRefusalCode;
  reason: string | null;
  /** When the gate lapses on its own, if llm-bawt said. */
  until: Date | null;
}

const REFUSAL_RE =
  /^\s*(?:request_failed:\s*)?(system_frozen|system_held)(?::\s*([\s\S]*?))?(?:\s*\(until ([^()]+)\))?\s*$/;

/** The refusal in a detail or warning string, or null when it is anything else. */
export function parseGateRefusal(text: unknown): GateRefusal | null {
  if (typeof text !== "string" || text.length > 2_000) return null;
  const match = REFUSAL_RE.exec(text);
  if (!match) return null;
  const reason = match[2]?.trim() || null;
  const parsed = match[3] ? Date.parse(match[3].trim()) : NaN;
  return {
    code: match[1] as GateRefusalCode,
    reason,
    until: Number.isFinite(parsed) ? new Date(parsed) : null,
  };
}

/** The refusal as llm-bawt words it; `parseGateRefusal` reads it back unchanged. */
export function formatGateRefusal(refusal: GateRefusal): string {
  const why = refusal.reason ? `: ${refusal.reason}` : "";
  const until = refusal.until ? ` (until ${refusal.until.toISOString()})` : "";
  return `${refusal.code}${why}${until}`;
}

const REFUSAL_STATUS: Record<GateRefusalCode, number> = { system_frozen: 503, system_held: 409 };

/** The refusal in an HTTP error detail, only with the status llm-bawt uses for that code. */
export function refusalFromDetail(status: number | null, detail: unknown): GateRefusal | null {
  const refusal = parseGateRefusal(detail);
  return refusal && REFUSAL_STATUS[refusal.code] === status ? refusal : null;
}

/**
 * The refusal in a non-ok HTTP response, or null. Accepts llm-bawt's
 * `{"detail": "..."}`, optionally behind BawtHub's `LLM Error: ` prefix.
 */
export function refusalFromHttp(status: number, bodyText: string): GateRefusal | null {
  if (status !== 503 && status !== 409) return null;
  try {
    const body: unknown = JSON.parse(bodyText.replace(/^\s*LLM Error:\s*/, ""));
    return refusalFromDetail(status, body && typeof body === "object" ? (body as { detail?: unknown }).detail : undefined);
  } catch {
    // Not JSON: llm-bawt always sends JSON, so plain text is never a refusal.
    return null;
  }
}

/** The first refusal among stream warnings, or null. */
export function refusalFromWarnings(warnings: readonly string[] | undefined): GateRefusal | null {
  for (const warning of warnings ?? []) {
    const refusal = parseGateRefusal(warning);
    if (refusal) return refusal;
  }
  return null;
}

/**
 * Wraps a refusal so it travels through code that only carries an Error. The
 * message is the refusal text, so a stream's `error` string still parses.
 */
export class GateRefusedError extends Error {
  readonly refusal: GateRefusal;
  constructor(refusal: GateRefusal) {
    super(formatGateRefusal(refusal));
    this.name = "GateRefusedError";
    this.refusal = refusal;
  }
}

function isGateRefusal(value: unknown): value is GateRefusal {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (v.code === "system_frozen" || v.code === "system_held")
    && (v.reason === null || typeof v.reason === "string") && (v.until === null || v.until instanceof Date);
}

/**
 * The refusal an error carries, directly or through its `cause` chain: a
 * {@link GateRefusedError}, or any error with a `refusal` (SteerRequestError).
 */
export function refusalFromError(error: unknown): GateRefusal | null {
  for (let current = error, depth = 0; current && depth < 5; depth++) {
    const refusal = (current as { refusal?: unknown }).refusal;
    if (isGateRefusal(refusal)) return refusal;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** Id prefix for the chat notice a refusal leaves in place of a reply. */
export const GATE_NOTICE_ID_PREFIX = "gate-";

export function gateNoticeId(messageId: string): string {
  return `${GATE_NOTICE_ID_PREFIX}${messageId}`;
}

function clockTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The plain chat notice for a refusal. */
export function gateRefusalNotice(refusal: GateRefusal, formatTime: (date: Date) => string = clockTime): string {
  const why = refusal.reason ? `: ${refusal.reason}` : "";
  if (refusal.code === "system_frozen") {
    const until = refusal.until ? ` until ${formatTime(refusal.until)}` : "";
    return `System frozen${why}. This message wasn't delivered; new messages are refused${until}.`;
  }
  return `System held${why}. This message wasn't delivered; try again shortly.`;
}

// ── Freeze API (BawtHub shape) ─────────────────────────────────────────

/** llm-bawt's bounds (operator_freeze.py); the maximum also comes with each status. */
export const FREEZE_MIN_TTL_SECONDS = 60;
export const FREEZE_REASON_MAX_CHARS = 500;
/** Same as llm-bawt's actor check: the verified user id has to pass it to be recorded. */
export const FREEZE_ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9._@+:-]{0,95}$/;

export interface FreezeScope {
  allAgents: boolean;
  bots: string[];
  backends: string[];
}

export interface SystemFreeze {
  gateId: number;
  actor: string;
  reason: string | null;
  scope: FreezeScope;
  createdAt: string;
  expiresAt: string;
  /** The caller owns it, so may thaw it without an override. */
  mine: boolean;
  /** "In the room" (TASK-1692): the user's own chat still reaches bots; bot work queues. */
  admitUser: boolean;
}

export interface SystemFreezeStatus {
  frozen: boolean;
  freezes: SystemFreeze[];
  /** False when llm-bawt predates the freeze API: nothing can be frozen, so nothing is. */
  supported: boolean;
  /** llm-bawt's TTL cap; null when unsupported. */
  maxTtlSeconds: number | null;
  /** The caller may freeze, thaw and override: a verified person, not a picked user or a bot. */
  canManage: boolean;
  /**
   * When the caller can't manage: "here" if a passkey sign-in on this site
   * verifies them, else the manage page on a site that can, or null if none.
   */
  signInAt: "here" | string | null;
}

export interface FreezeInput {
  reason: string;
  ttlSeconds: number;
  /** "In the room": admit the user's own chat. */
  admitUser?: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((name) => typeof name === "string");
const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

/**
 * A freeze input, or an error message. `maxTtlSeconds` is the cap llm-bawt
 * reported; without one (the server route) llm-bawt enforces its own.
 */
export function validateFreezeInput(value: unknown, maxTtlSeconds = Number.MAX_SAFE_INTEGER): FreezeInput | string {
  if (!isRecord(value)) return "Expected an object";
  const extra = Object.keys(value).filter((key) => key !== "reason" && key !== "ttlSeconds" && key !== "admitUser");
  if (extra.length) return `Unexpected field: ${extra.join(", ")}`;
  const reason = typeof value.reason === "string" ? value.reason.trim() : "";
  if (!reason) return "A freeze needs a reason";
  if (reason.length > FREEZE_REASON_MAX_CHARS) return `Reason is over ${FREEZE_REASON_MAX_CHARS} characters`;
  const ttl = value.ttlSeconds;
  if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < FREEZE_MIN_TTL_SECONDS || ttl > maxTtlSeconds) {
    return `Duration must be ${FREEZE_MIN_TTL_SECONDS}–${maxTtlSeconds} seconds`;
  }
  if (value.admitUser !== undefined && typeof value.admitUser !== "boolean") return "admitUser must be a boolean";
  return value.admitUser === true ? { reason, ttlSeconds: ttl, admitUser: true } : { reason, ttlSeconds: ttl };
}

export function isSystemFreeze(v: unknown): v is SystemFreeze {
  return isRecord(v) && Number.isSafeInteger(v.gateId) && typeof v.actor === "string"
    && (v.reason === null || typeof v.reason === "string")
    && isRecord(v.scope) && typeof v.scope.allAgents === "boolean" && isNames(v.scope.bots) && isNames(v.scope.backends)
    && isTime(v.createdAt) && isTime(v.expiresAt) && typeof v.mine === "boolean" && typeof v.admitUser === "boolean";
}

export function parseSystemFreezeStatus(value: unknown): SystemFreezeStatus {
  if (!isRecord(value) || typeof value.frozen !== "boolean" || !Array.isArray(value.freezes)
    || !value.freezes.every(isSystemFreeze) || typeof value.supported !== "boolean"
    || (value.supported ? !Number.isSafeInteger(value.maxTtlSeconds) : value.maxTtlSeconds !== null)
    || typeof value.canManage !== "boolean") {
    throw new Error("Invalid system freeze response");
  }
  return { ...(value as unknown as SystemFreezeStatus), signInAt: signInTarget(value.signInAt) };
}

/** "here", an https manage page, or null; anything else (or absent) is null. */
function signInTarget(value: unknown): "here" | string | null {
  if (value === "here") return "here";
  if (typeof value !== "string") return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** "all agents", or the bots/backends a freeze names. */
export function freezeScopeLabel(scope: FreezeScope): string {
  if (scope.allAgents) return "all agents";
  if (scope.backends.length) return `${scope.backends.join(", ")} agents`;
  return scope.bots.join(", ") || "no agents";
}

/**
 * TASK-3295: the strip's heading. "System frozen" only for a fleet-wide
 * freeze; a gate on named bots or backends says what it holds.
 */
export function freezeHeading(freeze: SystemFreeze): string {
  if (freeze.admitUser) return "In the room";
  if (freeze.scope.allAgents) return "System frozen";
  return `${freezeScopeLabel(freeze.scope)} held`;
}

/**
 * TASK-3295: the freezes the strip shows on this page. A fleet or backend
 * freeze shows everywhere; a gate on named bots shows only in those bots'
 * chats and on the ops page, so other chats don't read it as a system freeze.
 */
export function freezesShownAt(status: SystemFreezeStatus | undefined, pathname: string): SystemFreezeStatus | undefined {
  if (!status?.frozen) return status;
  const chatBot = chatRouteBot(pathname)?.toLowerCase();
  const onOps = pathname === "/ops" || pathname.startsWith("/ops/");
  const freezes = status.freezes.filter((f) => !f.scope.bots.length || onOps
    || (!!chatBot && f.scope.bots.some((bot) => bot.toLowerCase() === chatBot)));
  return freezes.length === status.freezes.length ? status : { ...status, freezes, frozen: freezes.length > 0 };
}
