const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The form once a save finishes: what the server now has, plus any field the
 * user changed after the save was `sent`. Those stay as unsaved edits.
 */
export function keepLaterEdits<T extends object>(current: T, sent: T, saved: T): T {
  const later = Object.entries(current).filter(([key, value]) => !same(value, sent[key as keyof T]));
  return { ...saved, ...Object.fromEntries(later) };
}
