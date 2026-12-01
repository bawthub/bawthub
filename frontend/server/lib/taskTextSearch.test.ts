import assert from "node:assert/strict";
import test from "node:test";

import { compareTaskSearchMatches, taskSearchTier } from "./taskTextSearch";

const at = (iso: string) => new Date(iso);

test("tiers: exact shortId, title word or phrase, title substring, then everything else", () => {
  assert.equal(taskSearchTier({ shortId: "TASK-1540", title: "Unrelated" }, "task-1540"), 0);
  assert.equal(taskSearchTier({ shortId: "TASK-1540", title: "Unrelated" }, "1540"), 0, "a bare number is the shortId");
  assert.equal(taskSearchTier({ shortId: "TASK-15401", title: "Unrelated" }, "1540"), 3, "a shortId substring is not exact");
  assert.equal(taskSearchTier({ shortId: "TASK-1", title: "board enhancements" }, "board"), 1);
  assert.equal(taskSearchTier({ shortId: "TASK-1", title: "Task Board: drag (fix)" }, "BOARD"), 1);
  assert.equal(taskSearchTier({ shortId: "TASK-1", title: "the board enhancements list" }, "board enhancements"), 1);
  assert.equal(taskSearchTier({ shortId: "TASK-1", title: "Dashboard polish" }, "board"), 2);
  assert.equal(taskSearchTier({ shortId: "TASK-1", title: "Spotlight ranking" }, "board"), 3);
  assert.equal(taskSearchTier({ shortId: "TASK-1", title: "a+b (c) [d]" }, "(c)"), 1, "regex metacharacters are literal");
});

test("an older title match outranks newer description-only matches; ties are newest first", () => {
  const titled = { id: "a", shortId: "TASK-1540", title: "board enhancements", updatedAt: at("2026-10-01T00:00:00Z") };
  const newer = { id: "b", shortId: "TASK-1585", title: "Turn logs panel", updatedAt: at("2026-10-27T00:00:00Z") };
  const newest = { id: "c", shortId: "TASK-1590", title: "Usage cards", updatedAt: at("2026-10-27T12:00:00Z") };
  const sorted = [newer, newest, titled].sort(compareTaskSearchMatches("board"));
  assert.deepEqual(sorted.map((t) => t.id), ["a", "c", "b"]);
});

test("equal tier and time fall back to id so paging is stable", () => {
  const time = at("2026-10-27T00:00:00Z");
  const rows = [
    { id: "z", shortId: "TASK-2", title: "x", updatedAt: time },
    { id: "m", shortId: "TASK-3", title: "x", updatedAt: time },
  ];
  assert.deepEqual(rows.sort(compareTaskSearchMatches("board")).map((t) => t.id), ["m", "z"]);
});
