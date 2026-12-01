/**
 * TASK-2253: the TaskRow header is a role="button" that toggles on Enter or
 * Space. Its children (status/priority Select, project combobox, portal
 * dropdowns whose React events bubble through the tree) handle those keys
 * themselves, so only a key pressed on the header itself toggles the row.
 */
export function rowHeaderToggles(event: { key: string; target: unknown; currentTarget: unknown }): boolean {
  return event.target === event.currentTarget && (event.key === "Enter" || event.key === " ");
}
