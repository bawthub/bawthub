import { arrayMove } from "@dnd-kit/sortable";
import type { HomeRowConfig } from "@/lib/navigation/types";

/**
 * Moves tile `activeId` onto `overId` (a tile id, or `row:<rowId>` for a row's
 * empty area). Same-row moves use arrayMove so dragging forward lands on the
 * target slot (including the last one); cross-row moves insert before the target.
 */
export function moveTile(rows: HomeRowConfig[], activeId: string, overId: string): HomeRowConfig[] {
  const source = rows.find((row) => row.items.some((item) => item.id === activeId));
  if (!source) return rows;
  const target = overId.startsWith("row:")
    ? rows.find((row) => row.id === overId.slice(4))
    : rows.find((row) => row.items.some((item) => item.id === overId));
  if (!target) return rows;
  if (source.id === target.id) {
    const oldIndex = source.items.findIndex((item) => item.id === activeId);
    const overIndex = source.items.findIndex((item) => item.id === overId);
    const newIndex = overIndex < 0 ? source.items.length - 1 : overIndex;
    if (oldIndex === newIndex) return rows;
    return rows.map((row) => row.id === source.id ? { ...row, items: arrayMove(row.items, oldIndex, newIndex) } : row);
  }
  const moving = source.items.find((item) => item.id === activeId)!;
  const without = rows.map((row) => ({ ...row, items: row.items.filter((item) => item.id !== activeId) }));
  return without.map((row) => {
    if (row.id !== target.id) return row;
    const overIndex = row.items.findIndex((item) => item.id === overId);
    const insertAt = overIndex < 0 ? row.items.length : overIndex;
    return { ...row, items: [...row.items.slice(0, insertAt), moving, ...row.items.slice(insertAt)] };
  });
}

/** The row new tiles go into: `rowId` while it still exists, else the first row. */
export function resolveTargetRowId(rows: HomeRowConfig[], rowId: string): string | null {
  return rows.some((row) => row.id === rowId) ? rowId : rows[0]?.id ?? null;
}
