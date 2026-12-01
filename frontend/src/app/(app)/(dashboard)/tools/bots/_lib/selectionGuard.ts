// A save/reactivate started on one bot must not apply its response to the
// editor after the user has selected another bot.
export function isSelectionCurrent(startedSlug: string, currentSlug: string): boolean {
  return Boolean(startedSlug) && startedSlug === currentSlug;
}
