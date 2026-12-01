// Keep the cross-bot homepage snapshots confined to the bots shown in Needs you.
export function groupRowsByBot<T extends { bot_id?: string | null }>(
  rows: T[],
  botIds: readonly string[],
): Map<string, T[]> {
  const groups = new Map(botIds.map((id) => [id, [] as T[]]));
  for (const row of rows) {
    const group = row.bot_id ? groups.get(row.bot_id) : undefined;
    if (group) group.push(row);
  }
  return groups;
}
