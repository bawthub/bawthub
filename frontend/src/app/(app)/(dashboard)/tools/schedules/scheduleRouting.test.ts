import assert from "node:assert/strict";
import { test } from "node:test";
import { runConversationUrl, runSelectedBot, scheduleFieldChanged, type PromptSchedule, type ScheduleRun } from "./api";
import { runTurnUrl } from "./operations";

const schedule = (extra: Partial<PromptSchedule> = {}) => ({ bot_id: "bot-original", ...extra } as PromptSchedule);
const run = (extra: Partial<ScheduleRun> = {}) => ({ snapshot: {}, turn_id: "turn-a", session_id: "session-a", ...extra } as ScheduleRun);

test("legacy fixed schedules do not acquire spurious execution edits on metadata save", () => {
  assert.equal(scheduleFieldChanged(schedule(), "target_mode", "specific"), false);
  assert.equal(scheduleFieldChanged(schedule(), "candidate_bot_ids", null), false);
  assert.equal(scheduleFieldChanged(schedule(), "bot_id", "bot-original"), false);
});
test("auto targeting distinguishes all candidates from explicitly empty selection", () => {
  assert.equal(scheduleFieldChanged(schedule(), "target_mode", "auto"), true);
  assert.equal(scheduleFieldChanged(schedule(), "bot_id", null), true);
  assert.equal(scheduleFieldChanged(schedule(), "candidate_bot_ids", []), true);
  assert.equal(scheduleFieldChanged(schedule({ candidate_bot_ids: [] }), "candidate_bot_ids", null), true);
});
test("candidate array identity and order do not cause false execution changes", () => {
  const current = schedule({ candidate_bot_ids: ["bot-a", "bot-b"] });
  assert.equal(scheduleFieldChanged(current, "candidate_bot_ids", ["bot-a", "bot-b"]), false);
  assert.equal(scheduleFieldChanged(current, "candidate_bot_ids", ["bot-b", "bot-a"]), false);
  assert.equal(scheduleFieldChanged(current, "candidate_bot_ids", ["bot-a"]), true);
});
test("run links use the selected occurrence recipient rather than current schedule definition", () => {
  const current = schedule({ target_mode: "auto", bot_id: null });
  const execution = run({ selected_bot_id: "bot-selected", snapshot: { bot_id: "bot-stale" } });
  const bot = runSelectedBot(current, execution);
  assert.equal(bot, "bot-selected");
  assert.equal(runConversationUrl(bot, execution), "/chat/bot-selected/session-a");
  assert.equal(runTurnUrl(bot, execution), "/ops/turn-logs?turn_id=turn-a&bot=bot-selected");
});
test("snapshot recipient is retained for historical fixed and automatic runs", () => {
  assert.equal(runSelectedBot(schedule(), run({ snapshot: { bot_id: "bot-previous" } })), "bot-previous");
  assert.equal(runSelectedBot(schedule({ target_mode: "auto", bot_id: null }), run({ snapshot: { bot_id: "bot-chosen" } })), "bot-chosen");
  assert.equal(runSelectedBot(schedule(), run()), "bot-original");
});
test("an unbound historical auto run stays unbound after the schedule changes to specific", () => {
  const execution = run({ selected_bot_id: null, snapshot: { bot_id: null, target_mode: "auto" } });
  const current = schedule({ target_mode: "specific", bot_id: "new-recipient" });
  assert.equal(runSelectedBot(current, execution), null);
  assert.equal(runConversationUrl(runSelectedBot(current, execution), execution), null);
  assert.equal(runTurnUrl(runSelectedBot(current, execution), execution), null);
});
test("modern snapshots with no recipient never inherit a current schedule target", () => {
  assert.equal(runSelectedBot(schedule(), run({ snapshot: { target_mode: "specific", bot_id: null } })), null);
});
test("unbound automatic occurrences never fabricate recipient links", () => {
  const execution = run();
  const bot = runSelectedBot(schedule({ target_mode: "auto", bot_id: null }), execution);
  assert.equal(bot, null);
  assert.equal(runConversationUrl(bot, execution), null);
  assert.equal(runTurnUrl(bot, execution), null);
});
