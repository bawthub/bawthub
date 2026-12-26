/** Group after search and sort, retaining the original rows for ID-based actions. */
export function groupUserAttributes<T extends { owner_bot_id?: string | null }>(
  rows: readonly T[], bots: readonly { slug: string; name: string }[],
) {
  const shared: T[] = [];
  const owned = new Map<string, T[]>();
  for (const row of rows) {
    const owner = row.owner_bot_id;
    if (owner == null) shared.push(row);
    else {
      const group = owned.get(owner);
      if (group) group.push(row);
      else owned.set(owner, [row]);
    }
  }
  const names = new Map(bots.map(({ slug, name }) => [slug, name]));
  return [
    ...(shared.length ? [{ key: "shared", label: "Shared with every bot", rows: shared }] : []),
    ...Array.from(owned, ([owner, rows]) => ({
      key: `bot:${owner}`, label: `Only ${names.get(owner)?.trim() || owner}`, rows,
    })),
  ];
}

/** Run an attribute delete, reporting failures instead of leaking an unhandled rejection. */
export async function runAttributeDelete(
  onDelete: (id: number) => void | Promise<void>,
  id: number,
  setError: (message: string | null) => void,
): Promise<boolean> {
  try {
    await onDelete(id);
    setError(null);
    return true;
  } catch (caught) {
    setError(caught instanceof Error ? caught.message : "Could not delete attribute.");
    return false;
  }
}
