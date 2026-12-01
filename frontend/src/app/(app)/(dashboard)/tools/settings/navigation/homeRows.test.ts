// TASK-2227: Home editor drag reorder and add-target fallback.

import assert from "node:assert/strict";
import test from "node:test";
import type { HomeRowConfig, HomeTileConfig } from "@/lib/navigation/types";
import { moveTile, resolveTargetRowId } from "./homeRows";

const tile = (id: string): HomeTileConfig => ({ id, target: { kind: "DESTINATION", destinationKey: `k.${id}` } } as HomeTileConfig);
const row = (id: string, ids: string[]): HomeRowConfig => ({ id, label: id, columns: 4, tileSize: "standard", items: ids.map(tile) });
const ids = (rows: HomeRowConfig[], rowId: string) => rows.find((r) => r.id === rowId)!.items.map((item) => item.id);

test("dragging forward within a row lands on the target slot", () => {
  const rows = [row("r1", ["A", "B", "C"])];
  assert.deepEqual(ids(moveTile(rows, "A", "C"), "r1"), ["B", "C", "A"]);
  assert.deepEqual(ids(moveTile(rows, "A", "B"), "r1"), ["B", "A", "C"]);
});

test("dragging backward within a row still works", () => {
  assert.deepEqual(ids(moveTile([row("r1", ["A", "B", "C"])], "C", "A"), "r1"), ["C", "A", "B"]);
});

test("cross-row moves insert before the target, or append on the row area", () => {
  const rows = [row("r1", ["A", "B"]), row("r2", ["X", "Y"])];
  const moved = moveTile(rows, "A", "Y");
  assert.deepEqual(ids(moved, "r1"), ["B"]);
  assert.deepEqual(ids(moved, "r2"), ["X", "A", "Y"]);
  assert.deepEqual(ids(moveTile(rows, "A", "row:r2"), "r2"), ["X", "Y", "A"]);
});

test("a vanished target row falls back to the first row", () => {
  const rows = [row("r1", []), row("r2", [])];
  assert.equal(resolveTargetRowId(rows, "r2"), "r2");
  assert.equal(resolveTargetRowId(rows, "row-deleted"), "r1");
  assert.equal(resolveTargetRowId([], "r1"), null);
});
