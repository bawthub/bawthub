import assert from "node:assert/strict";
import test from "node:test";
import type { MediaAsset } from "./api";
import { applyMediaChange, matchesFilters, noteMediaChange, parseMediaChange, type LiveMediaPage, type MediaChange } from "./mediaLive";

const asset = (id: string, over: Partial<MediaAsset> = {}): MediaAsset => ({ asset_id: id, kind: "image", filename: `${id}.png`,
  mime_type: "image/webp", size_bytes: 10, width: 1, height: 1, source: "chat_upload", owner_user_id: "operator",
  created_at: "2026-09-23T12:00:00+00:00", storage_key: null, public_url: null, ...over });
const page = (ids: string[], over: Partial<LiveMediaPage> = {}): LiveMediaPage => ({ items: ids.map((id) => asset(id)),
  total: 10, total_bytes: 100, limit: 3, offset: 0, as_of: 1000, ...over });
const added = (id: string, at = 2000): MediaChange => ({ change: "added", item: asset(id), at });
const removed = (id: string, at = 2000): MediaChange => ({ change: "removed", item: asset(id), at });
const ids = (list: MediaAsset[] | undefined) => (list ?? []).map((item) => item.asset_id);
const first = { offset: 0 };

test("only whole library frames are read", () => {
  const frame = { _type: "media_library_changed", change: "added", at: 5, item: asset("a") };
  assert.deepEqual(parseMediaChange(frame), { change: "added", item: asset("a"), at: 5 });
  for (const bad of [null, { ...frame, _type: "media_caption_changed" }, { ...frame, change: "moved" }, { ...frame, at: "5" },
    { ...frame, item: null }, { ...frame, item: { asset_id: "a" } }]) assert.equal(parseMediaChange(bad), null);
});

test("a new item goes first, is counted, and the page keeps its length", () => {
  const next = applyMediaChange(page(["a", "b", "c"]), added("n"), first, true);
  assert.deepEqual(ids(next.items), ["n", "a", "b"]);
  assert.deepEqual([next.total, next.total_bytes], [11, 110]);
});

test("a new item waits when scrolled, on a later page, or behind others waiting", () => {
  const before = page(["a", "b"]);
  const scrolled = applyMediaChange(before, added("n"), first, false);
  assert.equal(scrolled.items, before.items);
  assert.equal(scrolled.total, 10);
  assert.deepEqual(ids(applyMediaChange(scrolled, added("m"), first, true).waiting), ["m", "n"]);
  assert.deepEqual(ids(applyMediaChange(page(["a"]), added("n"), { offset: 48 }, true).waiting), ["n"]);
});

test("a waiting item that is deleted stops waiting and was never counted", () => {
  const next = applyMediaChange(page(["a"], { waiting: [asset("n"), asset("m")] }), removed("n"), first, true);
  assert.deepEqual(ids(next.waiting), ["m"]);
  assert.equal(next.total, 10);
});

test("a deleted item leaves the page; one from another page only leaves the count", () => {
  const here = applyMediaChange(page(["a", "b"]), removed("a"), first, false);
  assert.deepEqual([ids(here.items), here.total, here.total_bytes], [["b"], 9, 90]);
  const elsewhere = applyMediaChange(page(["a", "b"]), removed("z"), { offset: 48 }, false);
  assert.deepEqual([ids(elsewhere.items), elsewhere.total, elsewhere.total_bytes], [["a", "b"], 9, 90]);
});

test("nothing changes for items already listed, filtered out, or in a list read later", () => {
  const before = page(["a", "b"]);
  assert.equal(applyMediaChange(before, added("a"), first, true), before);
  assert.equal(applyMediaChange(before, added("n"), { ...first, kind: "file" }, true), before);
  assert.equal(applyMediaChange(before, removed("z"), { ...first, kind: "file" }, true), before);
  assert.equal(applyMediaChange(before, removed("z", 999), first, true), before);
  assert.equal(applyMediaChange(before, added("n", 999), first, true), before);
});

test("filters match as the server's do", () => {
  const item = asset("ma_1", { filename: "Cat_50%.PNG", caption: "A red fox in snow", storage_key: "library/x" });
  const match = (filters: object) => matchesFilters(item, { ...first, ...filters });
  assert.ok(match({ kind: "image", source: "chat_upload", q: "  cat_50% " }));
  assert.ok(match({ q: "snow fox" }), "description words in any order");
  assert.ok(match({ q: "LIBRARY/" }) && match({ q: "operator" }) && match({ q: "webp" }));
  assert.ok(!match({ q: "red dog" }) && !match({ source: "tool_generated" }));
  assert.ok(match({ since: "2026-09-23T12:00:00.000Z" }), "since is inclusive");
  assert.ok(!match({ until: "2026-09-23T12:00:00.000Z" }), "until is exclusive");
  assert.ok(!matchesFilters(asset("x", { filename: null }), { ...first, q: "null" }));
});

test("a replayed frame is seen once, and the memory is bounded", () => {
  const recent: MediaChange[] = [];
  assert.ok(noteMediaChange(recent, added("a")));
  assert.ok(!noteMediaChange(recent, added("a")));
  assert.ok(noteMediaChange(recent, removed("a")));
  for (let i = 0; i < 300; i++) noteMediaChange(recent, added(`n${i}`));
  assert.equal(recent.length, 200);
});
