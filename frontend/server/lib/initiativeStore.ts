import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { resolveTaskId } from "./taskLookup";

const MIN_LEASE_SECONDS = 60;
const MAX_LEASE_SECONDS = 60 * 60;
const DEFAULT_LEASE_SECONDS = 15 * 60;
// Consecutive deferrals (quota, approval, failure) before the initiative is held
// for a person instead of being woken again.
export const MAX_CONSECUTIVE_DEFERS = 5;
// Released runs in a row that added no completed evidence before the initiative
// is held: activity is not progress.
export const MAX_RUNS_WITHOUT_EVIDENCE = 3;
const MAX_DEFER_SECONDS = 24 * 60 * 60;
const DEFER_REASONS = new Set(["quota", "approval", "failure"]);

export type InitiativeDeferInput = {
  reason: "quota" | "approval" | "failure";
  // ISO deadline. Required for quota/failure; omitted for an approval wait,
  // which clears only when a wake names the same ref.
  until?: string | null;
  ref?: string | null;
};

export type InitiativeRunContext = {
  sessionId: string;
  turnId: string | null;
  triggerMessageId: string;
  botId: string;
};

export type InitiativeSnapshotInput = {
  mandateVersion: string;
  objective: string;
  acceptanceCriteria: string;
  currentTaskRef: string;
  nextAction: string;
  completedEvidence?: unknown[];
  blockers?: unknown[];
  operationIds?: unknown[];
  pendingCallbacks?: unknown[];
  unresolvedUncertainty?: string | null;
};

export type InitiativeEventInput = {
  kind: string;
  operationKey?: string | null;
  operationId?: string | null;
  outcome?: string | null;
  detail?: Prisma.InputJsonValue | null;
};

export class InitiativeConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InitiativeConflictError";
  }
}

export class InitiativeNotFoundError extends Error {
  constructor(message = "Task not found") {
    super(message);
    this.name = "InitiativeNotFoundError";
  }
}

// The initiative is paused (by a person or a cap) and must not run.
export class InitiativeHeldError extends InitiativeConflictError {
  constructor(public readonly heldBy: string | null, public readonly holdReason: string | null) {
    super(`initiative is held${heldBy ? ` by ${heldBy}` : ""}: ${holdReason ?? "no reason recorded"}`);
    this.name = "InitiativeHeldError";
  }
}

// The initiative is parked on quota/failure backoff or an approval.
export class InitiativeDeferredError extends InitiativeConflictError {
  constructor(
    public readonly deferReason: string,
    public readonly deferUntil: Date | null,
    public readonly deferRef: string | null,
  ) {
    super(
      deferUntil
        ? `initiative deferred (${deferReason}) until ${deferUntil.toISOString()}`
        : `initiative deferred (${deferReason}) awaiting ${deferRef ?? "resolution"}`,
    );
    this.name = "InitiativeDeferredError";
  }
}

function evidenceCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function deferData(input: InitiativeDeferInput, now: Date) {
  if (!input || typeof input !== "object" || !DEFER_REASONS.has(input.reason)) {
    throw new Error("defer.reason must be quota, approval or failure");
  }
  const ref = optionalText(input.ref, "defer.ref", 240);
  let until: Date | null = null;
  if (input.until !== undefined && input.until !== null) {
    until = new Date(requireText(input.until, "defer.until", 64));
    if (Number.isNaN(until.getTime())) throw new Error("defer.until must be an ISO timestamp");
    if (until <= now) throw new Error("defer.until must be in the future");
    if (until.getTime() - now.getTime() > MAX_DEFER_SECONDS * 1000) {
      throw new Error(`defer.until exceeds ${MAX_DEFER_SECONDS} seconds`);
    }
  }
  // An approval wait ends only on a wake naming its ref, never on time.
  if (input.reason === "approval" && until) throw new Error("defer.until must be omitted for approval");
  if (input.reason === "approval" ? !ref : !until) {
    throw new Error(input.reason === "approval" ? "defer.ref is required for approval" : "defer.until is required for quota and failure");
  }
  return { deferReason: input.reason, deferUntil: until, deferRef: ref };
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function requireText(value: unknown, field: string, max = 100_000): string {
  // Callers pass parsed JSON, so a missing or non-string field is a 400, not a TypeError.
  if (typeof value !== "string") throw new Error(`${field} is required`);
  const normalized = value.trim();
  if (!normalized) throw new Error(`${field} is required`);
  if (normalized.length > max) throw new Error(`${field} exceeds ${max} characters`);
  return normalized;
}

function optionalText(value: unknown, field: string, max = 100_000): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const normalized = value.trim();
  if (normalized.length > max) throw new Error(`${field} exceeds ${max} characters`);
  return normalized || null;
}

function leaseSeconds(value?: number): number {
  const seconds = value ?? DEFAULT_LEASE_SECONDS;
  if (!Number.isInteger(seconds) || seconds < MIN_LEASE_SECONDS || seconds > MAX_LEASE_SECONDS) {
    throw new Error(`leaseSeconds must be an integer between ${MIN_LEASE_SECONDS} and ${MAX_LEASE_SECONDS}`);
  }
  return seconds;
}

function jsonArray(value: unknown, field: string): Prisma.InputJsonValue {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  if (value.length > 500) throw new Error(`${field} exceeds 500 items`);
  return value as Prisma.InputJsonValue;
}

function checkpointData(snapshot: InitiativeSnapshotInput) {
  return {
    mandateVersion: requireText(snapshot.mandateVersion, "mandateVersion", 120),
    objective: requireText(snapshot.objective, "objective"),
    acceptanceCriteria: requireText(snapshot.acceptanceCriteria, "acceptanceCriteria"),
    currentTaskRef: requireText(snapshot.currentTaskRef, "currentTaskRef", 120),
    nextAction: requireText(snapshot.nextAction, "nextAction"),
    completedEvidence: jsonArray(snapshot.completedEvidence, "completedEvidence"),
    blockers: jsonArray(snapshot.blockers, "blockers"),
    operationIds: jsonArray(snapshot.operationIds, "operationIds"),
    pendingCallbacks: jsonArray(snapshot.pendingCallbacks, "pendingCallbacks"),
    unresolvedUncertainty: optionalText(snapshot.unresolvedUncertainty, "unresolvedUncertainty"),
  };
}

function eventData(event: InitiativeEventInput | undefined, releaseLease: boolean) {
  return {
    kind: event?.kind ? requireText(event.kind, "event.kind", 120) : releaseLease ? "run.released" : "checkpoint.written",
    operationKey: event?.operationKey ? requireText(event.operationKey, "event.operationKey", 240) : null,
    operationId: event?.operationId ? requireText(event.operationId, "event.operationId", 240) : null,
    outcome: event?.outcome ? requireText(event.outcome, "event.outcome", 120) : null,
    detail: event?.detail ?? Prisma.JsonNull,
  };
}

function publicState<T extends Record<string, unknown>>(state: T) {
  const { leaseTokenHash: _secret, ...safe } = state;
  return safe;
}

export async function getInitiativeState(taskRef: string) {
  const taskId = await resolveTaskId(taskRef);
  if (!taskId) return null;
  const state = await prisma.agentInitiativeState.findUnique({
    where: { taskId },
    include: {
      task: { select: { id: true, shortId: true, title: true, status: true } },
    },
  });
  return state ? publicState(state) : null;
}

export async function acquireInitiativeLease(input: {
  taskRef: string;
  // Omit to resume the stored checkpoint unchanged, so a later invocation
  // continues the same plan instead of writing a fresh one over it.
  snapshot?: InitiativeSnapshotInput;
  run: InitiativeRunContext;
  leaseSeconds?: number;
  expectedGeneration?: number;
  // The approval ref this wake reports as resolved; clears a matching approval defer.
  resolvedRef?: string | null;
}) {
  const taskId = await resolveTaskId(input.taskRef);
  if (!taskId) return null;
  const duration = leaseSeconds(input.leaseSeconds);
  const snapshot = input.snapshot === undefined ? null : checkpointData(input.snapshot);
  const resolvedRef = optionalText(input.resolvedRef, "resolvedRef", 240);
  const leaseToken = randomUUID();
  const leaseTokenHash = tokenHash(leaseToken);
  const runId = randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + duration * 1000);

  const state = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE
    `;
    if (locked.length === 0) throw new InitiativeNotFoundError();
    const current = await tx.agentInitiativeState.findUnique({ where: { taskId } });
    if (input.expectedGeneration !== undefined && current?.generation !== input.expectedGeneration) {
      throw new InitiativeConflictError(
        `stale initiative generation: expected ${input.expectedGeneration}, current ${current?.generation ?? "missing"}`,
      );
    }
    if (current?.leaseExpiresAt && current.leaseExpiresAt > now) {
      throw new InitiativeConflictError(
        `initiative lease is held by ${current.leaseOwner ?? "another run"} until ${current.leaseExpiresAt.toISOString()}`,
      );
    }
    if (current?.heldAt) throw new InitiativeHeldError(current.heldBy, current.holdReason);
    if (current?.deferReason) {
      const cleared = current.deferReason === "approval"
        ? !!current.deferRef && resolvedRef === current.deferRef
        : !!current.deferUntil && current.deferUntil <= now;
      if (!cleared) {
        throw new InitiativeDeferredError(current.deferReason, current.deferUntil, current.deferRef);
      }
    }
    if (!snapshot && !current) throw new Error("snapshot is required to create an initiative");
    const nextGeneration = (current?.generation ?? -1) + 1;
    const data = {
      ...(snapshot ?? {}),
      deferReason: null,
      deferUntil: null,
      deferRef: null,
      runStartedAt: now,
      runStartEvidenceCount: evidenceCount(snapshot ? snapshot.completedEvidence : current?.completedEvidence),
      generation: nextGeneration,
      leaseOwner: input.run.botId,
      leaseTokenHash,
      leaseExpiresAt: expiresAt,
      runId,
      runSessionId: input.run.sessionId,
      runTurnId: input.run.turnId,
      runTriggerMessageId: input.run.triggerMessageId,
    };
    // A create always has a snapshot (checked above); spread it explicitly so
    // the client type sees the required plan fields.
    const updated = current
      ? await tx.agentInitiativeState.update({ where: { taskId }, data })
      : await tx.agentInitiativeState.create({ data: { taskId, ...data, ...snapshot! } });
    await tx.agentInitiativeEvent.create({
      data: {
        taskId,
        runId,
        generation: nextGeneration,
        kind: "run.acquired",
        outcome: current ? "resumed" : "created",
        detail: {
          leaseExpiresAt: expiresAt.toISOString(),
          snapshot: snapshot ? "replaced" : "kept",
          ...(current?.deferReason ? { clearedDefer: current.deferReason } : {}),
        },
        sessionId: input.run.sessionId,
        turnId: input.run.turnId,
        triggerMessageId: input.run.triggerMessageId,
      },
    });
    return updated;
  });

  return { state: publicState(state), leaseToken };
}

export async function writeInitiativeCheckpoint(input: {
  taskRef: string;
  snapshot: InitiativeSnapshotInput;
  run: InitiativeRunContext;
  runId: string;
  leaseToken: string;
  expectedGeneration: number;
  leaseSeconds?: number;
  event?: InitiativeEventInput;
  releaseLease?: boolean;
  // Park the initiative instead of retrying now; implies releasing the lease.
  defer?: InitiativeDeferInput;
}) {
  const taskId = await resolveTaskId(input.taskRef);
  if (!taskId) return null;
  const duration = leaseSeconds(input.leaseSeconds);
  const snapshot = checkpointData(input.snapshot);
  if (!Number.isInteger(input.expectedGeneration) || input.expectedGeneration < 0) {
    throw new Error("expectedGeneration must be a non-negative integer");
  }
  const runId = requireText(input.runId, "runId", 120);
  const leaseTokenHash = tokenHash(requireText(input.leaseToken, "leaseToken", 200));
  const now = new Date();
  const defer = input.defer === undefined ? null : deferData(input.defer, now);
  const release = input.releaseLease === true || defer !== null;
  const expiresAt = new Date(now.getTime() + duration * 1000);
  const checkpointEvent = eventData(input.event, release);

  const state = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "taskId" FROM "AgentInitiativeState" WHERE "taskId" = ${taskId} FOR UPDATE`;
    const current = await tx.agentInitiativeState.findUnique({ where: { taskId } });
    if (!current) throw new InitiativeConflictError("initiative state does not exist");
    if (current.generation !== input.expectedGeneration) {
      throw new InitiativeConflictError(
        `stale initiative generation: expected ${input.expectedGeneration}, current ${current.generation}`,
      );
    }
    if (current.runId !== runId || current.leaseTokenHash !== leaseTokenHash) {
      throw new InitiativeConflictError("initiative lease token or run does not match current owner");
    }
    if (!current.leaseExpiresAt || current.leaseExpiresAt <= now) {
      throw new InitiativeConflictError("initiative lease expired; reacquire before writing");
    }
    const nextGeneration = current.generation + 1;
    const progressed = evidenceCount(snapshot.completedEvidence) > current.runStartEvidenceCount;
    const controls: Record<string, unknown> = {};
    const control: Record<string, unknown> = {};
    if (defer) {
      // A run that added evidence before deferring made progress: it resets
      // both counters and does not count toward the retry cap.
      const defers = progressed ? 0 : current.consecutiveDefers + 1;
      Object.assign(controls, defer, { consecutiveDefers: defers });
      if (progressed) controls.runsWithoutEvidence = 0;
      if (defers >= MAX_CONSECUTIVE_DEFERS) {
        Object.assign(controls, {
          heldAt: now,
          heldBy: "system",
          holdReason: `retry cap: ${defers} consecutive deferrals (last: ${defer.deferReason})`,
        });
        control.held = "retry_cap";
      }
    } else if (release) {
      const idle = progressed ? 0 : current.runsWithoutEvidence + 1;
      Object.assign(controls, { consecutiveDefers: 0, runsWithoutEvidence: idle });
      if (idle >= MAX_RUNS_WITHOUT_EVIDENCE) {
        Object.assign(controls, {
          heldAt: now,
          heldBy: "system",
          holdReason: `no progress: ${idle} runs in a row added no completed evidence`,
        });
        control.held = "no_progress";
      }
    } else if (progressed) {
      Object.assign(controls, { consecutiveDefers: 0 });
    }
    if (release && current.runStartedAt) {
      control.elapsedSeconds = Math.round((now.getTime() - current.runStartedAt.getTime()) / 1000);
      control.evidenceAdded = Math.max(0, evidenceCount(snapshot.completedEvidence) - current.runStartEvidenceCount);
    }
    if (defer) control.defer = { reason: defer.deferReason, until: defer.deferUntil?.toISOString() ?? null, ref: defer.deferRef };
    const updated = await tx.agentInitiativeState.update({
      where: { taskId },
      data: {
        ...snapshot,
        ...controls,
        generation: nextGeneration,
        leaseExpiresAt: release ? null : expiresAt,
        leaseOwner: release ? null : input.run.botId,
        leaseTokenHash: release ? null : leaseTokenHash,
        runId: release ? null : runId,
        runSessionId: input.run.sessionId,
        runTurnId: input.run.turnId,
        runTriggerMessageId: input.run.triggerMessageId,
      },
    });
    await tx.agentInitiativeEvent.create({
      data: {
        taskId,
        runId,
        generation: nextGeneration,
        ...checkpointEvent,
        ...(Object.keys(control).length
          ? {
              detail: {
                ...(checkpointEvent.detail && typeof checkpointEvent.detail === "object" && !Array.isArray(checkpointEvent.detail)
                  ? (checkpointEvent.detail as Record<string, unknown>)
                  : {}),
                control,
              } as Prisma.InputJsonValue,
            }
          : {}),
        sessionId: input.run.sessionId,
        turnId: input.run.turnId,
        triggerMessageId: input.run.triggerMessageId,
      },
    });
    return updated;
  });

  return publicState(state);
}

// Pause (hold) or resume an initiative outside any run. A hold wins over every
// wake; it does not interrupt a run already holding the lease, which can still
// checkpoint and release but cannot reacquire. Resume clears the hold, any
// defer and the progress counters.
export async function setInitiativeHold(input: {
  taskRef: string;
  held: boolean;
  actor: string;
  reason?: string | null;
}) {
  const taskId = await resolveTaskId(input.taskRef);
  if (!taskId) return null;
  const actor = requireText(input.actor, "actor", 120);
  const reason = input.held ? requireText(input.reason, "reason", 500) : optionalText(input.reason, "reason", 500);
  const now = new Date();
  const state = await prisma.$transaction(async (tx) => {
    // Same lock target and order as acquire (task row, then state row), so a
    // hold and an acquire serialize: acquire never decides on a stale unheld read.
    await tx.$queryRaw`SELECT "id" FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "taskId" FROM "AgentInitiativeState" WHERE "taskId" = ${taskId} FOR UPDATE`;
    const current = await tx.agentInitiativeState.findUnique({ where: { taskId } });
    if (!current) throw new InitiativeNotFoundError("initiative state does not exist");
    const data = input.held
      ? { heldAt: now, heldBy: actor, holdReason: reason }
      : {
          heldAt: null,
          heldBy: null,
          holdReason: null,
          deferReason: null,
          deferUntil: null,
          deferRef: null,
          consecutiveDefers: 0,
          runsWithoutEvidence: 0,
        };
    const updated = await tx.agentInitiativeState.update({ where: { taskId }, data });
    await tx.agentInitiativeEvent.create({
      data: {
        taskId,
        runId: `control-${randomUUID()}`,
        generation: current.generation,
        kind: input.held ? "control.held" : "control.resumed",
        outcome: actor,
        detail: reason ? { reason } : Prisma.JsonNull,
      },
    });
    return updated;
  });
  return publicState(state);
}

export async function listInitiativeEvents(taskRef: string, limit = 50) {
  const taskId = await resolveTaskId(taskRef);
  if (!taskId) return null;
  const bounded = Math.max(1, Math.min(limit, 200));
  return prisma.agentInitiativeEvent.findMany({
    where: { taskId },
    orderBy: { createdAt: "desc" },
    take: bounded,
  });
}
