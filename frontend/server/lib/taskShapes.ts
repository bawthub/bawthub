/**
 * Task payload shapes shared by the task reads (taskStore.ts) and the task
 * write handler (taskWrites/), so both return the same TaskFull.
 */

import { Prisma } from "@prisma/client";
import { dependencySelect } from "./dependencyUtils";

/** Full task payload returned by list/get/create/patch/dependency endpoints. */
export const taskFullArgs = Prisma.validator<Prisma.AgentTaskDefaultArgs>()({
  include: {
    project: { select: { id: true, name: true, color: true, icon: true } },
    steps: { orderBy: { orderIndex: "asc" } },
    dependsOn: { select: dependencySelect },
    dependedOnBy: { select: dependencySelect },
  },
});
export type TaskFull = Prisma.AgentTaskGetPayload<typeof taskFullArgs>;
