import assert from "node:assert/strict";
import test from "node:test";
import { canonicalMessageAuthor } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { formatMessageTimestamp } from "../chatTimestamps";
import { isSystemNotice, noticeLine } from "./systemNotice";

const nameOf = (id: string) => ({ ada: "Ada", bo: "Bo" })[id] ?? id;
const line = (text: string) => noticeLine(text, nameOf);
const json = (facts: object) => `\n${JSON.stringify(facts)}`;

test("each kind of notice says what happened in plain words", () => {
  const cases: [string, string][] = [
    [`[Finished work: the user asked you for something. Its answer is in the JSON below.]${json({ answer: "I'll look.\n\nDone.", done_by: "ada", task: "TASK-1", title: "Garden plan" })}`,
      "Ada finished: Garden plan"],
    [`[Card to check: you coordinate this card, and the bot in done_by has finished its part.\n- Close it.]${json({ task: "TASK-1", title: "Garden plan", done_by: "ada" })}`,
      "Card to check: Garden plan"],
    [`[Ops job receipt: an operation you started finished. The JSON below is its receipt.]${json({ operation: "sample.test-run", state: "succeeded", error_text: null })}`,
      "Job finished: sample.test-run"],
    [`[Ops job receipt: an operation you started finished.]${json({ operation: "sample.test-run", state: "failed", error_text: "exit 2" })}`, "Job failed: sample.test-run"],
    [`[Ops resume: an operation that ended your turn has finished.]${json({ operation: "sample.restart" })}`, "Back to work after sample.restart"],
    [`[Chain check: a card you own has no next event. The JSON below names it.\n- Take the next step.]${json({ task: "TASK-2", title: "Fix the gate" })}`, "Card needs a next step: Fix the gate"],
    [`[Chain check: an event your card was WAITING on has fired.]${json({ task: "TASK-2" })}`, "What a card waited for has happened: TASK-2"],
    ['[Approval requested: bo asks to run the ops operation sample.restart ("Restart the app", risk medium, severity medium) with arguments {"a": 1}.]\nDecide.', "Approval requested by Bo: Restart the app"],
    ["[Approval decided: request r-1 from ada to run sample.thaw is now cancelled, decided by a person.]\nNothing is left.", "Approval cancelled: sample.thaw"],
    ["[Delegated delivery failed — notification, not a retry]\nWorker: ada; task: TASK-3; delivery: d-1; failed turn: t-1.", "Message to Ada failed: TASK-3"],
    ['[Delivery cancelled: your message d-1 to bo (task: none) was cancelled before it ran. It began: "Hi"]\nNothing was done.', "Message to Bo cancelled"],
    [`[Wake-up skipped: it did not run. The JSON below gives the reason.]${json({ reason: "Skipped: TASK-4 is completed" })}`, "Wake-up skipped: TASK-4 is completed"],
    ['[Restart retry: the service restarted. Continue from there.]\nTASK-5 "A lamp" is yours now.', 'Picked up again after a restart: TASK-5 "A lamp" is yours now.'],
    [`[System notice: the page you handed over is done. "ended" below says how.\ncleared: go on.]${json({ ended: "cleared", site: "example.test" })}`, "Web page handoff over: the check is gone"],
    ["[Daily report] A.I. news, Tuesday, December 29\nThis person asked for this report.", "Daily report request · Dec 29 · A.I. news"],
    ["[Weekly report] Chess, go, and shogi, Monday, September 7\nThis person asked for this report.", "Weekly report request · Sep 7 · Chess, go, and shogi"],
    ["[First hello]\nSetup has just introduced you to this person.", "Asked to say hello"],
    ["[Scheduled wake-up from ada, TASK-6]\n\nTASK-6: check the **oven**.", "Wake-up: TASK-6: check the oven."],
    ["[Scheduled wake-up from ada]\n\nCheck whether the v1.2 import finished. If not, try again.", "Wake-up check: V1.2 import finished?"],
    ["[Scheduled wake-up from ada]\n\nTASK-6: see if bread is done; then eat.", "Wake-up check: TASK-6: Bread is done?"],
  ];
  for (const [text, expected] of cases) assert.equal(line(text), expected);
});

test("a notice nobody listed still reads as words, without brackets or JSON", () => {
  assert.equal(line("[GitHub Actions failed] sample/repo · CI on main at abc123\nRun: https://example.test/1"), "GitHub failed: CI on main at abc123");
  assert.equal(line("[Ops notice: a test run waits for memory. More later.]"), "Ops notice: a test run waits for memory");
  assert.equal(line("[System] Your model hit its limit, so this runs on the second one. Go on."), "Your model hit its limit, so this runs on the second one");
  assert.equal(line(`[Odd news: the JSON below says it.]${json({ operation: "sample.op" })}`), "Odd news: sample.op");
  assert.equal(line(`[Odd news — an aside]${json({ detail: 1 })}`), "Odd news");
  assert.equal(line('{"a":1}'), "System notice");
  assert.equal(line("Backup finished."), "Backup finished.");
  // A listed heading whose JSON was cut short falls back too.
  assert.equal(line('[Finished work: the user asked you for something. Pass it on.]\n{"answer": "cut'), "Finished work: the user asked you for something");
});

test("times are the reader's own", () => {
  const at = "2026-12-28T05:50:01Z";
  assert.equal(line(`[Monitor alert] Backup has been down since ${at}.\nLast error: none`), `Down: Backup, since ${formatMessageTimestamp(at)!.withDay}`);
  assert.equal(line(`[Monitor recovered] Night copy (backup.night) is back up at ${at}.`), `Back up: Night copy, at ${formatMessageTimestamp(at)!.withDay}`);
  assert.equal(line("[Monitor alert] Something else happened."), "Monitor alert: Something else happened");
});

test("the delivery's own wrapping is left out", () => {
  const inbox = `[Inbox: 2 messages arrived.]\n\n--- 1/2 · delivery d-1 ---\nMessage from bot 'system': Build is live.\n\n--- 2/2 · delivery d-2 ---\n[Finished work: x]${json({ done_by: "bo" })}`;
  assert.equal(line(inbox), "2 messages: Build is live.");
  assert.equal(line(`{"untrusted_content":true,"data":{}}\n\n${inbox}`), "2 messages: Build is live.");
  assert.equal(line("[Inbox: 2 messages]\n\n--- 1/2 · delivery d-1 ---\nMessage from bot 'ada': Hi."), "2 messages: Ada: Hi.");
});

test("only messages from BawtHub itself, or a bot's wake-up, are notices", () => {
  const message = (extra: Partial<Message>) => ({ id: "m", role: "user", content: "x", ...extra }) as Message;
  const scheduler = { schedule_id: "s", occurrence_id: "o", scheduled_for: "2026-12-28T05:50:01Z" } as Message["scheduler"];
  const system = canonicalMessageAuthor("bot", "system"), ada = canonicalMessageAuthor("bot", "ada"), sam = canonicalMessageAuthor("user", "sam");
  assert.equal(isSystemNotice(message({ author: system })), true);
  assert.equal(isSystemNotice(message({ author: canonicalMessageAuthor("system", "call-handover") })), true);
  assert.equal(isSystemNotice(message({ author: ada, scheduler })), true);
  assert.equal(isSystemNotice(message({ author: ada })), false);
  assert.equal(isSystemNotice(message({ author: sam })), false);
  assert.equal(isSystemNotice(message({ author: sam, scheduler })), false);
  assert.equal(isSystemNotice(message({ author: system, role: "assistant" })), false);
  assert.equal(isSystemNotice(message({ author: system, imageDataUrls: ["data:,"] })), false);
});
