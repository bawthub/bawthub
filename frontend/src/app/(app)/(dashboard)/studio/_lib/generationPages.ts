import type { InfiniteData } from "@tanstack/react-query";
import type { MediaGeneration, MediaGenerationList } from "./mediaApi";

export const GENERATIONS_PER_PAGE = 60;

export type GenerationPages = InfiniteData<MediaGenerationList>;

/** Where the next page starts, or undefined once everything is loaded. */
export function nextOffset(last: MediaGenerationList, pages: MediaGenerationList[]): number | undefined {
  const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
  return last.items.length > 0 && loaded < last.total ? loaded : undefined;
}

/**
 * Newest first, every item once: a picture made between two page loads pushes
 * the last one of the first page onto the second. Sorted page by page, so a
 * later page only ever adds to the end.
 */
export function galleryItems(data: GenerationPages | undefined): MediaGeneration[] {
  const seen = new Set<string>();
  return (data?.pages ?? []).flatMap((page) =>
    page.items
      .filter((item) => !seen.has(item.id) && seen.add(item.id))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
}

function mapPages(data: GenerationPages, change: (page: MediaGenerationList, index: number) => MediaGenerationList): GenerationPages {
  return { ...data, pages: data.pages.map(change) };
}

export function replaceItems(data: GenerationPages, fresh: MediaGeneration[]): GenerationPages {
  const byId = new Map(fresh.map((item) => [item.id, item]));
  return mapPages(data, (page) => ({ ...page, items: page.items.map((item) => byId.get(item.id) ?? item) }));
}

export function removeItem(data: GenerationPages, id: string): GenerationPages {
  return mapPages(data, (page) => ({
    ...page, items: page.items.filter((item) => item.id !== id), total: Math.max(page.total - 1, 0),
  }));
}

/** Put a new generation first, replacing the row if a refetch already brought it. */
export function addItem(data: GenerationPages | undefined, item: MediaGeneration): GenerationPages {
  if (!data?.pages.length) return { pages: [{ items: [item], total: 1 }], pageParams: [0] };
  const known = data.pages.some((page) => page.items.some((old) => old.id === item.id));
  return mapPages(data, (page, index) => {
    const rest = page.items.filter((old) => old.id !== item.id);
    return { ...page, items: index === 0 ? [item, ...rest] : rest, total: page.total + (known ? 0 : 1) };
  });
}
