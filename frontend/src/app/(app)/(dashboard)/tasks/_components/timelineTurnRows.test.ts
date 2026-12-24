import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeTurnRow, turnRowFromEvent, type BotTurnRow } from "./timelineTurnRows";

const row = (botId: string, id: string, at: string): BotTurnRow => ({ _botId: botId, id, created_at: at });

test("an event row becomes a timeline row; a missing or partial one is null", () => {
  const r = turnRowFromEvent("a", { id: "t1", created_at: "2026-01-01T00:00:00Z", status: "ok", trigger_author: { entity_type: "bot", entity_id: "b" }, tool_call_count: 3, latency_ms: 12 });
  assert.equal(r?._botId, "a");
  assert.equal(r?.tool_call_count, 3);
  assert.deepEqual(r?.trigger_author, { entity_type: "bot", entity_id: "b" });
  assert.equal(turnRowFromEvent("a", null), null);
  assert.equal(turnRowFromEvent("a", { id: "t1" }), null);
});

test("merge upserts by id, keeps newest per bot and leaves other bots alone", () => {
  const rows = [row("a", "1", "2026-01-01T00:00:01Z"), row("a", "2", "2026-01-01T00:00:02Z"), row("b", "9", "2026-01-01T00:00:00Z")];
  const merged = mergeTurnRow(rows, row("a", "3", "2026-01-01T00:00:03Z"), 2);
  assert.deepEqual(merged.filter((r) => r._botId === "a").map((r) => r.id), ["3", "2"]);
  assert.deepEqual(merged.filter((r) => r._botId === "b").map((r) => r.id), ["9"]);
  const updated = mergeTurnRow(merged, { ...row("a", "3", "2026-01-01T00:00:03Z"), status: "ok" }, 2);
  assert.equal(updated.filter((r) => r.id === "3").length, 1);
  assert.equal(updated.find((r) => r.id === "3")?.status, "ok");
});
