import { agentsApi } from "@/app/tasks/api";

/** Task titles rarely change, so one lookup per card is kept for the page's life. */
const titleCache = new Map<string, string>();

export function cachedTaskTitle(taskRef: string): string | null {
  return titleCache.get(taskRef) ?? null;
}

export async function loadTitle(taskRef: string): Promise<string | null> {
  const cached = titleCache.get(taskRef);
  if (cached) return cached;
  try {
    const task = await agentsApi.getTask(taskRef);
    const title = task.title || task.shortId;
    titleCache.set(taskRef, title);
    return title;
  } catch {
    return null;
  }
}
