// TASK-3403: every bot-naming column in schema.prisma is classified, so a new
// one can't silently leave a deleted bot's rows behind.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BOT_COLUMNS, HANDLED_COLUMNS } from "./deletedBotRows";

const schema = readFileSync(new URL("../../prisma/schema.prisma", import.meta.url), "utf8");

/** String columns whose name says they hold a bot slug or a (bot) actor id. */
function botNamingColumns(): string[] {
  const found: string[] = [];
  let model: string | null = null;
  for (const line of schema.split("\n")) {
    const open = /^model (\w+) \{/.exec(line);
    if (open) { model = open[1]; continue; }
    if (/^\}/.test(line)) { model = null; continue; }
    const field = /^\s+(\w+)\s+String\??(\s|$)/.exec(line);
    if (model && field && /bot|actorId/i.test(field[1])) found.push(`${model}.${field[1]}`);
  }
  return found.sort();
}

test("every bot-naming column in the schema is classified", () => {
  const columns = botNamingColumns();
  assert.ok(columns.includes("BotReplyNotification.botId"), "the scan finds known columns");
  const unclassified = columns.filter((c) => !(c in BOT_COLUMNS));
  assert.deepEqual(unclassified, [],
    "classify these in BOT_COLUMNS (server/lib/deletedBotRows.ts): delete, detach or keep");
  const stale = Object.keys(BOT_COLUMNS).filter((c) => !columns.includes(c));
  assert.deepEqual(stale, [], "BOT_COLUMNS names columns the schema no longer has");
});

test("every delete/detach column has a step, and no keep column does", () => {
  const acted = Object.entries(BOT_COLUMNS).filter(([, a]) => a !== "keep").map(([c]) => c).sort();
  assert.deepEqual([...HANDLED_COLUMNS].sort(), acted);
});
