/**
 * TASK-1396: the one task write handler. Every AgentTask and AgentStep write,
 * from every route, job and script, runs as an operation of
 * TaskUpdateHandler.run (taskWriteGuard.test.ts holds that):
 *
 *   await TaskUpdateHandler.run(actor, async (ctx) => {
 *     await ctx.writeStatus({ taskId, data: { status: "REVIEW", response } });
 *     await ctx.tx.someReceipt.create(...);   // non-task rows ride along
 *   });
 *
 * run owns the single Prisma interactive transaction. Its operations apply
 * the status invariants (rows.ts), take locks in the one safe order (focus
 * lock first, focus.ts), write their audits naming `actor` in the same
 * transaction, and collect the tasks they touched. Only after the
 * transaction commits does run bump the projects it was asked to touch
 * (ctx.touchProjects), then publish one task_changed event for everything it
 * touched (publish.ts), fire the afterTaskWrite hooks (the embedding nudge)
 * and the onTaskMoved hooks (bot handoffs). A rollback touches and publishes nothing.
 *
 * run does not nest: an operation that needs another one takes the ctx it
 * was given. Calling run inside a run throws instead of opening a second
 * transaction that would commit apart from the first.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma } from "@prisma/client";
import { activityRow, type Actor } from "../agentActivity";
import { prisma } from "../prisma";
import { setArchivedMany } from "./archive";
import { lockFocus, reorderFocus } from "./focus";
import { patchTask } from "./patch";
import { writePositions } from "./rows";
import { taskFullArgs } from "../taskShapes";
import { publishTaskChanged } from "./publish";
import { readTaskChange } from "./taskChange";
import {
  createTask, deleteProject, promoteTask, regenerateTask, setTaskDependency, softDeleteTask,
} from "./records";
import type { ScopedActivity, TaskMove, TaskWriteEvent, WriteScope } from "./scope";
import { startWork, writeStatus } from "./status";
import { createSteps, deleteStep, deleteSteps, reorderSteps, replaceSteps, updateStep, updateSteps } from "./steps";

export { FocusConflictError, FocusRequestError } from "./focus";
export { BugLockedError, TaskWriteConflictError, type CreateTaskInput, type RegeneratedStep } from "./records";
export type { PatchTaskInput, PatchTaskResult } from "./patch";
export type { TaskStatusWrite } from "./status";
export * as claims from "./claims";
export type { BulkStepUpdate, CreateStepInput, UpdateStepInput } from "./steps";
export type { ScopedActivity, TaskMove, TaskStanding, TaskWriteEvent, TaskWriteOp } from "./scope";

// ── Post-commit hooks ────────────────────────────────────────────────────

export type AfterTaskWriteHook = (event: TaskWriteEvent) => void | Promise<void>;

const afterTaskWriteHooks: AfterTaskWriteHook[] = [];

/**
 * Register a hook for committed content writes (create, update, regenerate,
 * delete: the embeddable text may have changed). Hooks run in order after
 * the run commits; a throwing hook is logged and never reaches the writer.
 * Returns an unsubscribe function.
 */
export function onAfterTaskWrite(hook: AfterTaskWriteHook): () => void {
  afterTaskWriteHooks.push(hook);
  return () => {
    const idx = afterTaskWriteHooks.indexOf(hook);
    if (idx !== -1) afterTaskWriteHooks.splice(idx, 1);
  };
}

async function fireAfterTaskWrite(events: Iterable<TaskWriteEvent>): Promise<void> {
  for (const event of events) {
    for (const hook of afterTaskWriteHooks) {
      try {
        await hook(event);
      } catch (err) {
        console.error("[taskWrites] afterTaskWrite hook failed", { event, err });
      }
    }
  }
}

export type TaskMovedHook = (move: TaskMove) => void;

const taskMovedHooks: TaskMovedHook[] = [];

/**
 * Register a hook for committed writes that changed a card's status or owner,
 * whoever wrote it. One run reports one move per card, from where it started
 * to where it ended. Hooks only start work; the writer never waits on them.
 */
export function onTaskMoved(hook: TaskMovedHook): void {
  taskMovedHooks.push(hook);
}

function fireTaskMoved(moves: Iterable<TaskMove>): void {
  for (const move of moves) {
    if (move.before.status === move.after.status && move.before.botId === move.after.botId) continue;
    for (const hook of taskMovedHooks) {
      try {
        hook(move);
      } catch (err) {
        console.error("[taskWrites] onTaskMoved hook failed", { move, err });
      }
    }
  }
}

/**
 * Bump each project's updatedAt, one autocommit statement per row (no lock
 * ordering to get wrong). A project deleted meanwhile is skipped. The write
 * has committed, so a failure is logged, never thrown at the writer.
 */
async function touchProjects(projectIds: ReadonlySet<string>): Promise<void> {
  if (projectIds.size === 0) return;
  const now = new Date();
  try {
    await Promise.all([...projectIds].map((id) =>
      prisma.agentProject.updateMany({ where: { id }, data: { updatedAt: now } })));
  } catch (err) {
    console.error("[taskWrites] project touch failed", { projectIds: [...projectIds], err });
  }
}

// ── The run ──────────────────────────────────────────────────────────────

/** The operations a run offers, bound to its transaction and actor. */
function contextFor(s: WriteScope, projectTouches: Set<string>) {
  /**
   * TASK-1754: the assignee bot's own edit to a task or its steps means it is
   * working on it (startWork: QUEUED/REFINED to IN_PROGRESS). A write that
   * sets a status itself keeps the status it asked for.
   */
  const working = async <T>(taskId: string, result: T): Promise<T> => {
    await startWork(s, taskId);
    return result;
  };
  return {
    /** The run's transaction, for non-task rows (receipts, projects); task rows only through the operations. */
    get tx(): Prisma.TransactionClient { return s.tx; },
    actor: s.actor,
    /**
     * Bump these projects' updatedAt (the Projects page sorts by it) once the
     * run commits, before its task_changed publish (TASK-1402). Deferred, not
     * written in the transaction: a task row lock held while waiting on a
     * project row would deadlock against deleteProject (project, then tasks).
     */
    touchProjects: (...projectIds: Array<string | null | undefined>) => {
      for (const id of projectIds) if (id) projectTouches.add(id);
    },
    /** Audit rows naming the run's actor, written with the run. */
    record: (...activities: ScopedActivity[]) => s.record(...activities),
    /** Take the focus lock now: required first when the run will lock several task rows. */
    lockFocus: () => lockFocus(s.tx),

    createTask: (input: Parameters<typeof createTask>[1]) => createTask(s, input),
    patchTask: async (input: Parameters<typeof patchTask>[1]) => {
      const result = await patchTask(s, input);
      if (input.fields.status !== undefined || !(await startWork(s, input.taskId))) return result;
      // Promoted after patchTask read the row: return the row as it now stands.
      const task = await s.tx.agentTask.findUniqueOrThrow({ where: { id: input.taskId }, include: taskFullArgs.include });
      return { ...result, task };
    },
    /** TASK-1754: the assignee bot linked its turn to the task (see startWork). */
    startWork: (taskId: string) => startWork(s, taskId),
    softDeleteTask: (taskId: string) => softDeleteTask(s, taskId),
    /** TASK-1679: Archive all / its Undo; the guard decides on the locked rows. */
    setArchivedMany: (taskIds: readonly string[], guard: Parameters<typeof setArchivedMany>[2]) => setArchivedMany(s, taskIds, guard),
    writeStatus: (write: Parameters<typeof writeStatus>[1]) => writeStatus(s, write),
    promoteTask: (task: Parameters<typeof promoteTask>[1]) => promoteTask(s, task),
    regenerateTask: (taskId: string, title: string, steps: Parameters<typeof regenerateTask>[3]) => regenerateTask(s, taskId, title, steps),
    reorderTasks: (orderedIds: readonly string[]) => writePositions(s, orderedIds),
    reorderFocus: (orderedIds: readonly string[]) => reorderFocus(s, orderedIds),
    connectDependency: (taskId: string, depId: string) => setTaskDependency(s, taskId, depId, true),
    disconnectDependency: (taskId: string, depId: string) => setTaskDependency(s, taskId, depId, false),
    deleteProject: (projectId: string) => deleteProject(s, projectId),

    createSteps: async (taskId: string, steps: Parameters<typeof createSteps>[2]) => working(taskId, await createSteps(s, taskId, steps)),
    // A step of another task (or none) is null with nothing written, so the
    // URL's task must not start work either (TASK-1129).
    updateStep: async (taskId: string, stepId: string, fields: Parameters<typeof updateStep>[3]) => {
      const step = await updateStep(s, taskId, stepId, fields);
      return step ? working(taskId, step) : null;
    },
    deleteStep: async (taskId: string, stepId: string) => {
      const step = await deleteStep(s, taskId, stepId);
      return step ? working(taskId, step) : null;
    },
    deleteSteps: async (taskId: string, stepIds: readonly string[]) => working(taskId, await deleteSteps(s, taskId, stepIds)),
    updateSteps: async (taskId: string, updates: Parameters<typeof updateSteps>[2]) => working(taskId, await updateSteps(s, taskId, updates)),
    replaceSteps: async (taskId: string, steps: Parameters<typeof replaceSteps>[2]) => working(taskId, await replaceSteps(s, taskId, steps)),
    reorderSteps: (taskId: string, orderedStepIds: readonly string[]) => reorderSteps(s, taskId, orderedStepIds),
  };
}

export type TaskWriteContext = ReturnType<typeof contextFor>;

/** Transaction options a run may need (isolation and timeout). */
export type TaskWriteOptions = { isolationLevel?: Prisma.TransactionIsolationLevel; timeout?: number; maxWait?: number };

const inRun = new AsyncLocalStorage<true>();

async function run<T>(actor: Actor, fn: (ctx: TaskWriteContext) => Promise<T>, options?: TaskWriteOptions): Promise<T> {
  if (inRun.getStore()) {
    throw new Error("TaskUpdateHandler.run cannot nest: pass the outer run's ctx to the inner write");
  }
  const touched = new Set<string>();
  const projectTouches = new Set<string>();
  const events = new Map<string, TaskWriteEvent>();
  const moves = new Map<string, TaskMove>();
  const result = await prisma.$transaction((tx) => inRun.run(true, async () => {
    let open = true;
    const touch = (...taskIds: string[]) => { for (const id of taskIds) touched.add(id); };
    const scope: WriteScope = {
      get tx() {
        if (!open) throw new Error("TaskUpdateHandler: this run has finished; its ctx cannot write");
        return tx;
      },
      actor,
      touch,
      content: (event) => {
        touch(event.taskId);
        events.set(`${event.op}:${event.taskId}`, event);
      },
      moved: (move) => {
        moves.set(move.taskId, { ...move, before: moves.get(move.taskId)?.before ?? move.before });
      },
      record: async (...activities) => {
        if (activities.length === 0) return;
        const rows = activities.map((a) => activityRow({ ...a, ...actor }));
        if (rows.length === 1) await scope.tx.agentActivity.create({ data: rows[0] });
        else await scope.tx.agentActivity.createMany({ data: rows });
        touch(...activities.flatMap((a) => (a.taskId ? [a.taskId] : [])));
      },
    };
    try {
      return await fn(contextFor(scope, projectTouches));
    } finally {
      open = false;
    }
  }), options);
  // Committed. Project touches land before the publish, so a UI refetching on
  // task_changed sees the new project order. The publish is fire-and-forget
  // (it never rejects); the hooks are awaited, each failure logged.
  await touchProjects(projectTouches);
  void publishTaskChanged(touched, touched.size > 0 ? await readTaskChange(touched) : null);
  fireTaskMoved(moves.values());
  await fireAfterTaskWrite(events.values());
  return result;
}

export const TaskUpdateHandler = { run } as const;
