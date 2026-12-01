/**
 * Dependency utilities — ported from src/app/api/tasks/tasks/dependencyUtils.ts.
 */

import { prisma } from "./prisma";

export const dependencySelect = {
  id: true,
  shortId: true,
  title: true,
  status: true,
} as const;

export function normalizeDependencyIds(dependsOnIds: string[]): string[] {
  return [...new Set(dependsOnIds.map((id) => id.trim()).filter(Boolean))];
}

export async function ensureDependencyTargetsExist(
  dependsOnIds: string[],
): Promise<void> {
  if (dependsOnIds.length === 0) return;
  const existing = await prisma.agentTask.findMany({
    where: { id: { in: dependsOnIds }, status: { not: "DELETED" } },
    select: { id: true },
  });

  if (existing.length !== dependsOnIds.length) {
    const found = new Set(existing.map((task) => task.id));
    const missing = dependsOnIds.filter((id) => !found.has(id));
    throw new Error(`Dependency tasks not found: ${missing.join(", ")}`);
  }
}

export async function hasDependencyCycle(
  taskId: string,
  dependsOnIds: string[],
): Promise<boolean> {
  if (dependsOnIds.includes(taskId)) return true;

  const cache = new Map<string, string[]>();

  async function getNextIds(id: string): Promise<string[]> {
    if (cache.has(id)) return cache.get(id)!;
    const task = await prisma.agentTask.findUnique({
      where: { id },
      select: { dependsOn: { select: { id: true } } },
    });
    const next = task?.dependsOn.map((dep) => dep.id) ?? [];
    cache.set(id, next);
    return next;
  }

  for (const depId of dependsOnIds) {
    const queue = [depId];
    const seen = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current === taskId) return true;
      if (seen.has(current)) continue;
      seen.add(current);

      const next = await getNextIds(current);
      for (const id of next) {
        if (!seen.has(id)) queue.push(id);
      }
    }
  }

  return false;
}
