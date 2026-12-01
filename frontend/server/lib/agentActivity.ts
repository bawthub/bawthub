/**
 * Agent activity recording — ported from src/lib/agentActivity.ts.
 * Adapted for Hono (uses Context instead of NextRequest for actor resolution).
 */

import type { Prisma } from "@prisma/client";
import type { Context } from "hono";
import { prisma } from "./prisma";
import type { AppEnv } from "./env";
import { requestUser } from "./identity/requestUser";
import { serviceCaller } from "./identity/serviceCaller";

export type ActivityActorType = "user" | "bot" | "system" | "cron";

export interface ActivityInput {
  type: string;
  actorType: ActivityActorType;
  actorId?: string | null;
  taskId?: string | null;
  projectId?: string | null;
  meta?: Record<string, unknown>;
}

export interface Actor {
  actorType: ActivityActorType;
  actorId: string | null;
}

/** Server-side writers with no request actor: task dispatch (its failure paths) and the project-manager cron. */
export const DISPATCH_ACTOR: Actor = { actorType: "system", actorId: "task-dispatch" };
export const CRON_PM_ACTOR: Actor = { actorType: "cron", actorId: "project-manager" };

/**
 * The request's actor: the service caller serviceAuth admitted (a bot or
 * cron job), else the request user. With sign-in sessions on, a caller
 * exists only with the service token (TASK-1467 §7), so a forged bot header
 * is attributed to the signed-in user, never the bot.
 */
export function resolveActor(c: Context<AppEnv>): Actor {
  const caller = serviceCaller(c);
  if (caller?.kind === "bot") return { actorType: "bot", actorId: caller.botId };
  if (caller?.kind === "cron") return { actorType: "cron", actorId: caller.job };
  if (caller?.kind === "service") return { actorType: "system", actorId: "service" };

  // The request user: the authenticated actor, or (TASK-1413, no identity
  // proxy) the picked user userGuard validated against the profile directory.
  const user = requestUser(c);
  if (user) {
    return { actorType: "user", actorId: user };
  }

  return { actorType: "user", actorId: null };
}

/** The AgentActivity row for an input; every writer, in or out of a transaction, maps through here. */
export function activityRow(input: ActivityInput): Prisma.AgentActivityCreateManyInput {
  return {
    type: input.type,
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    taskId: input.taskId ?? null,
    projectId: input.projectId ?? null,
    meta: input.meta as Prisma.InputJsonValue | undefined,
  };
}

export async function recordActivity(input: ActivityInput): Promise<void> {
  try {
    await prisma.agentActivity.create({ data: activityRow(input) });
  } catch (err) {
    console.error(`[activity] Failed to record ${input.type}:`, err);
  }
}
