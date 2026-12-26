import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MediaGeneration } from "./mediaApi";
import { addItem, galleryItems, nextOffset, removeItem, replaceItems, type GenerationPages } from "./generationPages";

const gen = (id: string, minute: number, status = "completed") =>
  ({ id, status, created_at: `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z` }) as MediaGeneration;

const pages = (total: number, ...items: MediaGeneration[][]): GenerationPages =>
  ({ pages: items.map((page) => ({ items: page, total })), pageParams: items.map((_, i) => i) });

const ids = (data: GenerationPages) => galleryItems(data).map((item) => item.id);

describe("Studio's gallery pages", () => {
  it("loads on until everything is there, and stops on an empty page", () => {
    const { pages: two } = pages(3, [gen("c", 3), gen("b", 2)], [gen("a", 1)]);
    assert.equal(nextOffset(two[0], [two[0]]), 2);
    assert.equal(nextOffset(two[1], two), undefined);
    assert.equal(nextOffset({ items: [], total: 9 }, [two[0], { items: [], total: 9 }]), undefined);
  });

  it("shows an item once when a new one pushed it onto the next page", () => {
    assert.deepEqual(ids(pages(3, [gen("b", 2), gen("c", 3)], [gen("b", 2), gen("a", 1)])), ["c", "b", "a"]);
  });

  it("adds a new generation first and only once", () => {
    const start = pages(2, [gen("b", 2)], [gen("a", 1)]);
    const added = addItem(start, gen("c", 3));
    assert.deepEqual(ids(added), ["c", "b", "a"]);
    assert.equal(added.pages[1].total, 3);
    assert.equal(addItem(added, gen("c", 3)).pages[0].total, 3);
    assert.deepEqual(ids(addItem(undefined, gen("c", 3))), ["c"]);
  });

  it("updates and removes an item on any page", () => {
    const start = pages(2, [gen("b", 2)], [gen("a", 1, "pending")]);
    assert.equal(replaceItems(start, [gen("a", 1)]).pages[1].items[0].status, "completed");
    const removed = removeItem(start, "a");
    assert.deepEqual(ids(removed), ["b"]);
    assert.equal(removed.pages[0].total, 1);
  });
});
