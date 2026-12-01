/**
 * TASK-2253: a reorder from a filtered list names only the visible tasks.
 * Positions are project-wide, so writing 0..n-1 to just those collides with
 * the hidden ones. Merge instead: the moved tasks take, in their new order,
 * the slots they held in the full project order; every other task keeps its
 * slot. The result is the whole project order to write.
 */
export function mergeReorder(projectOrder: readonly string[], orderedIds: readonly string[]): string[] {
  const moved = new Set(orderedIds);
  const queue = orderedIds.filter((id) => projectOrder.includes(id));
  let next = 0;
  return projectOrder.map((id) => (moved.has(id) ? queue[next++] : id));
}
