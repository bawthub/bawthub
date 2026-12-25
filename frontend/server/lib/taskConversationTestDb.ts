// In-process Prisma boundary for association/dispatch tests. Each test file runs
// in its own Node test worker; transactions serialize like the task-row lock in
// PostgreSQL, and the fake enforces immutable identity + one primary per task.
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

// Prisma's test-only query envelope is heterogeneous and inspected dynamically.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Args = { where?: Row; data?: Row; select?: Row; include?: Row; orderBy?: Row | Row[]; take?: number };

export function createTaskConversationTestDb(): PrismaClient {
  const tasks: Row[] = [];
  const identities: Row[] = [];
  const sessions: Row[] = [];
  const turns: Row[] = [];
  const notifications: Row[] = [];
  const activities: Row[] = [];
  let nextTransaction: Promise<unknown> = Promise.resolve();
  let sequence = 0;
  const stamp = () => new Date(1700000000000 + sequence++);

  function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, value]) => {
      if (key === "OR") return (value as Row[]).some((part) => matches(row, part));
      if (key === "AND") return (value as Row[]).every((part) => matches(row, part));
      if (key === "NOT") return !matches(row, value as Row);
      if (key === "taskId_sessionId") return matches(row, value as Row);
      if (key === "taskSessionId_triggerMessageId") return matches(row, value as Row);
      if (key === "taskSession") return matches(sessions.find((s) => s.id === row.taskSessionId) ?? {}, value as Row);
      if (key === "identity") return matches(identities.find((i) => i.sessionId === row.sessionId) ?? {}, (value as Row).is);
      if (key === "metadata") return matches(row.metadata ?? {}, value as Row);
      if (key === "equals") return row.taskId === value;
      if (value && typeof value === "object" && !(value instanceof Date)) {
        if ("path" in value) {
          const actual = (value.path as string[]).reduce((v, part) => v?.[part], row[key]);
          if ("array_contains" in value) return Array.isArray(actual) && value.array_contains.every((entry: unknown) => actual.includes(entry));
          return actual === value.equals;
        }
        if ("gte" in value) return row[key] >= value.gte;
        if ("in" in value) return (value.in as unknown[]).includes(row[key]);
        if ("not" in value) return row[key] !== value.not;
      }
      return row[key] === value;
    });
  }

  function order(rows: Row[], by?: Row | Row[]): Row[] {
    const fields = by ? (Array.isArray(by) ? by : [by]) : [];
    return [...rows].sort((a, b) => {
      for (const field of fields) {
        const [key, direction] = Object.entries(field)[0];
        const av = a[key] instanceof Date ? a[key].getTime() : a[key];
        const bv = b[key] instanceof Date ? b[key].getTime() : b[key];
        const comparison = av < bv ? -1 : av > bv ? 1 : 0;
        if (comparison) return direction === "desc" ? -comparison : comparison;
      }
      return 0;
    });
  }

  function project(row: Row | undefined, args: Args = {}): Row | null {
    if (!row) return null;
    const joined: Row = { ...row };
    if (args.include?.turns) {
      const spec = args.include.turns === true ? {} : args.include.turns;
      joined.turns = order(turns.filter((t) => t.taskSessionId === row.id), spec.orderBy).map((t) => ({ ...t }));
    }
    if (args.include?.taskSession) {
      const session = sessions.find((s) => s.id === row.taskSessionId);
      joined.taskSession = { ...session, task: project(tasks.find((t) => t.id === session?.taskId), args.include.taskSession.include?.task ?? {}) };
    }
    if (args.include?.project) joined.project = row.project ?? null;
    if (args.include?.steps) joined.steps = [];
    if (args.select) {
      return Object.fromEntries(Object.entries(args.select).filter(([, enabled]) => enabled).map(([key, spec]) => [key,
        key === "task" ? project(tasks.find((t) => t.id === row.taskId), spec as Args) : joined[key],
      ]));
    }
    return joined;
  }

  function model(rows: Row[], kind: "task" | "identity" | "session" | "turn" | "notification" | "activity") {
    const find = (args: Args) => rows.find((r) => matches(r, args.where));
    const read = (args: Args = {}) => project(find(args), args);
    const remove = (where: Row = {}) => {
      let count = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (!matches(rows[i], where)) continue;
        const [deleted] = rows.splice(i, 1);
        if (kind === "task") {
          removeSessions({ taskId: deleted.id });
        } else if (kind === "session") {
          for (let j = turns.length - 1; j >= 0; j--) if (turns[j].taskSessionId === deleted.id) turns.splice(j, 1);
        }
        count++;
      }
      return { count };
    };
    return {
      findUnique: async (args: Args) => read(args),
      findUniqueOrThrow: async (args: Args) => {
        const value = read(args);
        if (!value) throw new Error(`${kind} not found`);
        return value;
      },
      findFirst: async (args: Args) => project(order(rows.filter((r) => matches(r, args.where)), args.orderBy)[0], args),
      findMany: async (args: Args = {}) => order(rows.filter((r) => matches(r, args.where)), args.orderBy).slice(0, args.take).map((r) => project(r, args)),
      count: async (args: Args = {}) => rows.filter((r) => matches(r, args.where)).length,
      create: async (args: Args) => {
        const data = args.data!;
        if (kind === "identity" && identities.some((i) => i.sessionId === data.sessionId)) throw new Error("duplicate session identity");
        if (kind === "session") {
          if (!tasks.some((t) => t.id === data.taskId)) throw new Error("missing task FK");
          if (!identities.some((i) => i.sessionId === data.sessionId)) throw new Error("missing identity FK");
          if (sessions.some((s) => s.taskId === data.taskId && s.sessionId === data.sessionId)) throw new Error("duplicate task session");
        }
        const row = {
          id: kind === "identity" ? data.sessionId : randomUUID(),
          ...(kind === "task" ? { projectId: null, description: null, imageUrls: [], status: "QUEUED", response: null, agentBotId: null } : {}),
          ...(kind === "session" ? { isPrimary: false } : {}),
          createdAt: stamp(), linkedAt: stamp(), lastUsedAt: stamp(), updatedAt: stamp(),
          ...data,
        };
        rows.push(row);
        return project(row, args);
      },
      update: async (args: Args) => {
        const row = find(args);
        if (!row) throw new Error(`${kind} not found`);
        if (kind === "session" && args.data?.isPrimary === true && sessions.some((s) => s.taskId === row.taskId && s.id !== row.id && s.isPrimary)) {
          throw new Error("one primary per task partial unique index");
        }
        Object.assign(row, args.data, { updatedAt: stamp() });
        return project(row, args);
      },
      updateMany: async (args: Args) => {
        const matching = rows.filter((r) => matches(r, args.where));
        for (const row of matching) Object.assign(row, args.data);
        return { count: matching.length };
      },
      delete: async (args: Args) => {
        const row = read(args);
        if (!row) throw new Error(`${kind} not found`);
        remove(args.where);
        return row;
      },
      deleteMany: async (args: Args) => remove(args.where),
      upsert: async (args: Args & { create: Row; update: Row }) => {
        const found = find(args);
        if (found) {
          Object.assign(found, args.update);
          return project(found, args);
        }
        return model(rows, kind).create({ ...args, data: args.create });
      },
    };
  }
  function removeSessions(where: Row) {
    return model(sessions, "session").deleteMany({ where });
  }
  const db = {
    agentTask: model(tasks, "task"),
    agentConversationIdentity: model(identities, "identity"),
    agentTaskSession: model(sessions, "session"),
    agentTaskTurn: model(turns, "turn"),
    agentProject: model([], "task"),
    botReplyNotification: model(notifications, "notification"),
    agentActivity: model(activities, "activity"),
    agentTaskTextRevision: model([], "activity"),
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes('FROM "AgentTask"')) {
        const task = tasks.find((t) => t.id === values[0]);
        return task ? [{ ...task, focusRank: task.focusRank ?? null, archivedAt: task.archivedAt ?? null, projectId: task.projectId ?? null }] : [];
      }
      if (strings.join("?").includes("pg_advisory_xact_lock")) return [{ locked: true }];
      // writePositions: only the cards that move, and no updatedAt stamp.
      if (strings.join("?").includes('UPDATE "AgentTask" AS t SET "position"')) {
        return (values[0] as string[]).flatMap((id, position) => {
          const task = tasks.find((t) => t.id === id);
          if (!task || (task.position ?? 0) === position) return [];
          task.position = position;
          return [{ id }];
        });
      }
      throw new Error(`Unexpected SQL in task test: ${strings.join("?")}`);
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => {
      // Queue the whole transaction, not individual queries: two Promise.all
      // first links both observe the committed primary/identity of the winner.
      const transaction = nextTransaction.then(async () => {
        const tables = [tasks, identities, sessions, turns, notifications, activities];
        const snapshot = tables.map((rows) => structuredClone(rows));
        try {
          return await fn(db);
        } catch (error) {
          tables.forEach((rows, index) => rows.splice(0, rows.length, ...snapshot[index]));
          throw error;
        }
      });
      nextTransaction = transaction.catch(() => undefined);
      return transaction;
    },
    $disconnect: async () => {},
  };
  return db as unknown as PrismaClient;
}
