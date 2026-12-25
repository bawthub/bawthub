import { Prisma, type TaskAssociationSource } from "@prisma/client";
import { prisma } from "./prisma";
import { taskWhere } from "./taskLookup";
import { publishTaskChanged } from "./taskWrites/publish";
import { readTaskChange } from "./taskWrites/taskChange";
import { MAX_TASK_CONTEXT_TURNS, TaskConversationContextError } from "./taskConversationContextLimits";

const sessionInclude = {
  turns: { orderBy: [{ linkedAt: "asc" as const }, { id: "asc" as const }] },
} satisfies Prisma.AgentTaskSessionInclude;

export type TaskConversationSession = Prisma.AgentTaskSessionGetPayload<{
  include: typeof sessionInclude;
}>;

/** Bounded projection for a range read. Association ownership and task fields live here. */
export async function timelineTaskAssociations(
  botId: string, userId: string, sessionIds: readonly string[], limit = 2000,
) {
  if (sessionIds.length > limit) throw new RangeError("Too many timeline sessions");
  if (!sessionIds.length) return { sessions: [], turns: [] };
  const sessions = await prisma.agentTaskSession.findMany({
    where: {
      botId, userId, sessionId: { in: [...sessionIds] },
      identity: { is: { botId, userId } },
    },
    take: limit + 1,
    orderBy: [{ sessionId: "asc" }, { taskId: "asc" }],
    select: {
      id: true, sessionId: true, task: {
        select: { shortId: true, title: true, status: true, updatedAt: true },
      },
    },
  });
  if (sessions.length > limit) throw new RangeError("Too many timeline task links");
  const turns = sessions.length ? await prisma.agentTaskTurn.findMany({
    where: { taskSessionId: { in: sessions.map((s) => s.id) } },
    take: limit + 1,
    orderBy: [{ taskSessionId: "asc" }, { triggerMessageId: "asc" }],
    select: { taskSessionId: true, triggerMessageId: true },
  }) : [];
  if (sessions.length + turns.length > limit) throw new RangeError("Too many timeline task links");
  return { sessions, turns };
}

export interface UpsertTaskAssociationInput {
  taskRef: string;
  sessionId: string;
  botId: string;
  userId: string;
  source: TaskAssociationSource;
  makePrimary?: boolean;
  turn?: {
    triggerMessageId: string;
    turnId?: string | null;
    source?: TaskAssociationSource;
  };
}

export interface TaskAssociationList {
  task: { id: string; shortId: string };
  sessions: TaskConversationSession[];
  /** Primary session when present, otherwise the most recently used link. */
  continuationSessionId: string | null;
}

export interface TaskAssociationMatch {
  task: { id: string; shortId: string };
  session: {
    id: string;
    sessionId: string;
    botId: string;
    userId: string;
    isPrimary: boolean;
  };
  turn: {
    id: string;
    triggerMessageId: string;
    turnId: string | null;
  };
}

export type TaskAssociationResolution =
  | { status: "unassociated"; matches: [] }
  | { status: "unique"; task: { id: string; shortId: string }; matches: TaskAssociationMatch[] }
  | { status: "ambiguous"; tasks: Array<{ id: string; shortId: string }>; matches: TaskAssociationMatch[] };

export interface BatchAssociationResolution {
  byTriggerMessageId: Record<string, TaskAssociationResolution>;
  byTurnId: Record<string, TaskAssociationResolution>;
}

export class TaskConversationStoreError extends Error {
  constructor(
    readonly code: "TASK_NOT_FOUND" | "SESSION_NOT_FOUND" | "ASSOCIATION_CONFLICT",
    message: string,
  ) {
    super(message);
    this.name = "TaskConversationStoreError";
  }
}

async function lockTask(
  tx: Prisma.TransactionClient,
  taskRef: string,
): Promise<{ id: string; shortId: string }> {
  const task = await tx.agentTask.findUnique({
    where: taskWhere(taskRef),
    select: { id: true, shortId: true },
  });
  if (!task) {
    throw new TaskConversationStoreError("TASK_NOT_FOUND", `Task ${taskRef} was not found`);
  }

  // The stable parent row is the serialization point for every primary-session
  // decision, including the empty-child-table case where no session row exists
  // to lock yet. The partial unique index remains the final database invariant.
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "AgentTask"
    WHERE "id" = ${task.id}
    FOR UPDATE`;
  if (locked.length === 0) {
    throw new TaskConversationStoreError("TASK_NOT_FOUND", `Task ${taskRef} was not found`);
  }
  return task;
}

/**
 * Run a write to one task's conversation links, then publish the same
 * task_changed event every other task write sends, so open cards show it
 * (TASK-4034). A rollback publishes nothing; the caller never waits on it.
 */
async function writeTaskLinks<T>(
  taskRef: string,
  write: (tx: Prisma.TransactionClient, task: { id: string; shortId: string }) => Promise<T>,
  changed: (result: T) => boolean = () => true,
): Promise<T> {
  const { taskId, result } = await prisma.$transaction(async (tx) => {
    const task = await lockTask(tx, taskRef);
    return { taskId: task.id, result: await write(tx, task) };
  });
  if (changed(result)) {
    const ids = new Set([taskId]);
    void readTaskChange(ids).then((change) => publishTaskChanged(ids, change));
  }
  return result;
}

async function selectPrimary(
  tx: Prisma.TransactionClient,
  taskId: string,
  taskSessionId: string,
): Promise<void> {
  // Clear first so the PostgreSQL partial unique index is never transiently
  // violated. Both updates are protected by lockTask() and commit atomically.
  await tx.agentTaskSession.updateMany({
    where: { taskId, isPrimary: true, id: { not: taskSessionId } },
    data: { isPrimary: false },
  });
  await tx.agentTaskSession.update({
    where: { id: taskSessionId },
    data: { isPrimary: true },
  });
}

/**
 * Idempotently link a task to one llm-bawt session and, optionally, one exact
 * turn. The first session becomes primary. Later calls refresh metadata and
 * lastUsedAt without replacing the primary unless makePrimary is explicit.
 */
export function upsertTaskAssociation(
  input: UpsertTaskAssociationInput,
): Promise<TaskConversationSession> {
  return writeTaskLinks(input.taskRef, (tx, task) => linkTaskSessionInTx(tx, task, input));
}

/**
 * The link itself, on the caller's transaction. The caller holds the task row
 * (lockTask, or a task this transaction created); `input.taskRef` is ignored.
 */
export async function linkTaskSessionInTx(
  tx: Prisma.TransactionClient,
  task: { id: string },
  input: Omit<UpsertTaskAssociationInput, "taskRef">,
): Promise<TaskConversationSession> {
  const sessionId = input.sessionId.toLowerCase();
  const triggerMessageId = input.turn?.triggerMessageId.toLowerCase();
  const turnId = input.turn?.turnId?.toLowerCase() ?? input.turn?.turnId;
  // Session ids are globally unique in llm-bawt. Serialize all links for one
  // normalized session (even across different tasks) before checking immutable
  // ownership, so concurrent/case-variant writers cannot contradict it.
  await tx.$queryRaw<Array<{ locked: boolean }>>`
    SELECT true AS locked
    FROM pg_advisory_xact_lock(hashtextextended(${sessionId}, 700))`;
  const ownership = await tx.agentConversationIdentity.findUnique({
    where: { sessionId },
    select: { botId: true, userId: true },
  });
  if (ownership && (ownership.botId !== input.botId || ownership.userId !== input.userId)) {
    throw new TaskConversationStoreError(
      "ASSOCIATION_CONFLICT",
      "The linked session belongs to a different bot or user",
    );
  }
  if (!ownership) {
    await tx.agentConversationIdentity.create({
      data: { sessionId, botId: input.botId, userId: input.userId },
    });
  }

  const now = new Date();
  const existingSession = await tx.agentTaskSession.findUnique({
    where: {
      taskId_sessionId: { taskId: task.id, sessionId },
    },
    select: { id: true, botId: true, userId: true },
  });

  const session = existingSession
    ? await tx.agentTaskSession.update({
        where: { id: existingSession.id },
        data: { source: input.source, lastUsedAt: now },
      })
    : await tx.agentTaskSession.create({
        data: {
          taskId: task.id,
          sessionId,
          botId: input.botId,
          userId: input.userId,
          source: input.source,
          lastUsedAt: now,
        },
      });

  if (input.turn) {
    await tx.agentTaskTurn.upsert({
      where: {
        taskSessionId_triggerMessageId: {
          taskSessionId: session.id,
          triggerMessageId: triggerMessageId!,
        },
      },
      create: {
        taskSessionId: session.id,
        triggerMessageId: triggerMessageId!,
        turnId: turnId ?? null,
        source: input.turn.source ?? input.source,
      },
      update: {
        ...(input.turn.turnId === undefined ? {} : { turnId }),
        source: input.turn.source ?? input.source,
      },
    });
  }

  const existingPrimary = await tx.agentTaskSession.findFirst({
    where: { taskId: task.id, isPrimary: true },
    select: { id: true },
  });
  if (input.makePrimary || !existingPrimary) {
    await selectPrimary(tx, task.id, session.id);
  }

  return tx.agentTaskSession.findUniqueOrThrow({
    where: { id: session.id },
    include: sessionInclude,
  });
}

/** List every linked conversation and exact turn for a UUID or TASK-N ref. */
export async function listTaskAssociations(taskRef: string): Promise<TaskAssociationList> {
  const task = await prisma.agentTask.findUnique({
    where: taskWhere(taskRef),
    select: { id: true, shortId: true },
  });
  if (!task) {
    throw new TaskConversationStoreError("TASK_NOT_FOUND", `Task ${taskRef} was not found`);
  }

  const sessions = await prisma.agentTaskSession.findMany({
    where: { taskId: task.id },
    orderBy: [{ isPrimary: "desc" }, { lastUsedAt: "desc" }, { id: "asc" }],
    include: sessionInclude,
  });
  return {
    task,
    sessions,
    continuationSessionId: sessions[0]?.sessionId ?? null,
  };
}

/**
 * Browser-only read: scope at the source and read at most one overflow sentinel
 * before materializing session groups. The internal all-associations API above
 * intentionally retains its complete, cross-user contract.
 */
export async function listUserTaskAssociations(
  taskRef: string,
  userId: string,
): Promise<TaskAssociationList> {
  const task = await prisma.agentTask.findUnique({
    where: taskWhere(taskRef),
    select: { id: true, shortId: true },
  });
  if (!task) {
    throw new TaskConversationStoreError("TASK_NOT_FOUND", `Task ${taskRef} was not found`);
  }
  const turns = await prisma.agentTaskTurn.findMany({
    where: { taskSession: { taskId: task.id, userId } },
    orderBy: [{ linkedAt: "asc" }, { id: "asc" }],
    take: MAX_TASK_CONTEXT_TURNS + 1,
  });
  if (turns.length > MAX_TASK_CONTEXT_TURNS) {
    throw new TaskConversationContextError(
      "TOO_MANY_TURNS",
      `Task context is limited to ${MAX_TASK_CONTEXT_TURNS} linked turns`,
    );
  }
  // Do not include turns here: that would reintroduce an unbounded nested read.
  // Empty linked sessions still provide conversation/continuation navigation.
  const sessions = await prisma.agentTaskSession.findMany({
    where: { taskId: task.id, userId },
    orderBy: [{ isPrimary: "desc" }, { lastUsedAt: "desc" }, { id: "asc" }],
  });
  const bySession = new Map<string, typeof turns>();
  for (const turn of turns) {
    const group = bySession.get(turn.taskSessionId) ?? [];
    group.push(turn);
    bySession.set(turn.taskSessionId, group);
  }
  return {
    task,
    sessions: sessions.map((session) => ({
      ...session,
      turns: bySession.get(session.id) ?? [],
    })),
    continuationSessionId: sessions[0]?.sessionId ?? null,
  };
}

function normalizeIdentifiers(values: readonly string[] | undefined): string[] {
  return [...new Set(
    (values ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean),
  )];
}

function toMatch(
  row: Prisma.AgentTaskTurnGetPayload<{
    include: {
      taskSession: {
        include: { task: { select: { id: true; shortId: true } } };
      };
    };
  }>,
): TaskAssociationMatch {
  return {
    task: row.taskSession.task,
    session: {
      id: row.taskSession.id,
      sessionId: row.taskSession.sessionId,
      botId: row.taskSession.botId,
      userId: row.taskSession.userId,
      isPrimary: row.taskSession.isPrimary,
    },
    turn: {
      id: row.id,
      triggerMessageId: row.triggerMessageId,
      turnId: row.turnId,
    },
  };
}

function classify(matches: TaskAssociationMatch[]): TaskAssociationResolution {
  const taskMap = new Map(matches.map((match) => [match.task.id, match.task]));
  const tasks = [...taskMap.values()].sort((a, b) => a.shortId.localeCompare(b.shortId));
  if (tasks.length === 0) return { status: "unassociated", matches: [] };
  if (tasks.length === 1) return { status: "unique", task: tasks[0], matches };
  return { status: "ambiguous", tasks, matches };
}

/**
 * Resolve exact task associations in one query. Results are returned for every
 * requested identifier, including explicit unassociated and ambiguous states.
 */
export async function resolveTaskAssociationsBatch(input: {
  triggerMessageIds?: readonly string[];
  turnIds?: readonly string[];
}): Promise<BatchAssociationResolution> {
  const triggerMessageIds = normalizeIdentifiers(input.triggerMessageIds);
  const turnIds = normalizeIdentifiers(input.turnIds);
  const rows = triggerMessageIds.length || turnIds.length
    ? await prisma.agentTaskTurn.findMany({
        where: {
          OR: [
            ...(triggerMessageIds.length ? [{ triggerMessageId: { in: triggerMessageIds } }] : []),
            ...(turnIds.length ? [{ turnId: { in: turnIds } }] : []),
          ],
        },
        orderBy: [{ linkedAt: "asc" }, { id: "asc" }],
        include: {
          taskSession: {
            include: { task: { select: { id: true, shortId: true } } },
          },
        },
      })
    : [];
  const byMessage = new Map<string, TaskAssociationMatch[]>();
  const byTurn = new Map<string, TaskAssociationMatch[]>();
  for (const row of rows) {
    const match = toMatch(row);
    const messageMatches = byMessage.get(match.turn.triggerMessageId);
    if (messageMatches) messageMatches.push(match);
    else byMessage.set(match.turn.triggerMessageId, [match]);
    if (match.turn.turnId) {
      const turnMatches = byTurn.get(match.turn.turnId);
      if (turnMatches) turnMatches.push(match);
      else byTurn.set(match.turn.turnId, [match]);
    }
  }

  return {
    byTriggerMessageId: Object.fromEntries(
      triggerMessageIds.map((id) => [id, classify(byMessage.get(id) ?? [])]),
    ),
    byTurnId: Object.fromEntries(
      turnIds.map((id) => [id, classify(byTurn.get(id) ?? [])]),
    ),
  };
}

/** Make one already-linked session the task's sole primary conversation. */
export function setPrimaryTaskSession(
  taskRef: string,
  sessionId: string,
  owner?: { userId: string },
): Promise<TaskConversationSession> {
  const normalizedSessionId = sessionId.toLowerCase();
  return writeTaskLinks(taskRef, async (tx, task) => {
    const session = await tx.agentTaskSession.findUnique({
      where: { taskId_sessionId: { taskId: task.id, sessionId: normalizedSessionId } },
      select: { id: true, userId: true },
    });
    if (!session || owner && session.userId !== owner.userId) {
      throw new TaskConversationStoreError(
        "SESSION_NOT_FOUND",
        `Session ${sessionId} is not linked to ${task.shortId}`,
      );
    }

    await selectPrimary(tx, task.id, session.id);
    return tx.agentTaskSession.findUniqueOrThrow({
      where: { id: session.id },
      include: sessionInclude,
    });
  });
}

/** Unlink one exact turn without touching another task or session. */
export function unlinkTaskTurn(
  taskRef: string,
  sessionId: string,
  triggerMessageId: string,
  owner?: { userId: string },
): Promise<{ deleted: boolean }> {
  const normalizedSessionId = sessionId.toLowerCase();
  const normalizedTriggerMessageId = triggerMessageId.toLowerCase();
  return writeTaskLinks(taskRef, async (tx, task) => {
    const session = await tx.agentTaskSession.findUnique({
      where: { taskId_sessionId: { taskId: task.id, sessionId: normalizedSessionId } },
      select: { id: true, userId: true },
    });
    if (!session || owner && session.userId !== owner.userId) {
      throw new TaskConversationStoreError(
        "SESSION_NOT_FOUND",
        `Session ${sessionId} is not linked to ${task.shortId}`,
      );
    }

    const result = await tx.agentTaskTurn.deleteMany({
      where: {
        taskSessionId: session.id,
        triggerMessageId: normalizedTriggerMessageId,
      },
    });
    return { deleted: result.count > 0 };
  }, (result) => result.deleted);
}

/**
 * Unlink a whole conversation (turns cascade). If it was primary, promote the
 * most recently used remaining session while the same task lock is held.
 */
export function unlinkTaskSession(
  taskRef: string,
  sessionId: string,
  owner?: { userId: string },
): Promise<{ deleted: boolean; promotedSessionId: string | null }> {
  const normalizedSessionId = sessionId.toLowerCase();
  return writeTaskLinks(taskRef, async (tx, task) => {
    const session = await tx.agentTaskSession.findUnique({
      where: { taskId_sessionId: { taskId: task.id, sessionId: normalizedSessionId } },
      select: { id: true, isPrimary: true, userId: true },
    });
    if (!session || owner && session.userId !== owner.userId) {
      return { deleted: false, promotedSessionId: null };
    }

    await tx.agentTaskSession.delete({ where: { id: session.id } });
    if (!session.isPrimary) return { deleted: true, promotedSessionId: null };

    const replacement = await tx.agentTaskSession.findFirst({
      where: { taskId: task.id },
      orderBy: [{ lastUsedAt: "desc" }, { linkedAt: "asc" }, { id: "asc" }],
      select: { id: true, sessionId: true },
    });
    if (replacement) await selectPrimary(tx, task.id, replacement.id);
    return {
      deleted: true,
      promotedSessionId: replacement?.sessionId ?? null,
    };
  }, (result) => result.deleted);
}
