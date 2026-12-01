/** Stable key for a profile subject (entity type + id). */
export function profileSubjectKey(entityType: string, entityId: string): string {
  return `${entityType}:${entityId}`;
}

/**
 * Whether a profile refresh should overwrite the editable draft fields
 * (display name, description, ...). Only hydrate when the subject changed
 * or the caller explicitly asks (e.g. after saving details); background
 * refreshes (color change, bots-updated, attribute edits) keep unsaved edits.
 */
export function shouldHydrateDrafts(lastHydratedKey: string | null, requestKey: string, force = false): boolean {
  return force || lastHydratedKey !== requestKey;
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
