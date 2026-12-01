import type { PromptRevision } from "./types";

export function revisionStorageKey(slug: string) {
  return `bawthub-bot-prompt-revisions:${slug}`;
}

export function readRevisions(slug: string): PromptRevision[] {
  if (!slug) return [];
  try {
    const raw = localStorage.getItem(revisionStorageKey(slug));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PromptRevision[];
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 30);
  } catch {
    return [];
  }
}

export function writeRevisions(slug: string, revisions: PromptRevision[]) {
  if (!slug) return;
  localStorage.setItem(revisionStorageKey(slug), JSON.stringify(revisions.slice(0, 30)));
}

// Revisions state is loaded asynchronously after a slug change, so for a
// moment it still holds the previous bot's list (or [] on first load). Only
// persist when the list was loaded for the slug it would be written under.
export function persistRevisions(
  selectedSlug: string,
  ownerSlug: string,
  revisions: PromptRevision[],
  write: (slug: string, revisions: PromptRevision[]) => void = writeRevisions,
): boolean {
  if (!selectedSlug || ownerSlug !== selectedSlug) return false;
  write(selectedSlug, revisions);
  return true;
}
