import { afterEach, beforeEach, it, mock } from "node:test";
import assert from "node:assert/strict";
import { chatOpened, noteBotMessaged, noteInput, reportBotInUse } from "./botInUse";

let told: string[] = [];
let ends: (() => void)[] = [];
let clock = 1_000_000;

beforeEach(() => {
  // Later than any earlier test, whose input is still remembered.
  clock += 1_000_000;
  mock.timers.enable({ apis: ["Date"], now: clock });
  (globalThis as { window?: unknown }).window = new EventTarget();
  told = [];
  ends = [reportBotInUse((bot) => told.push(bot))];
});
afterEach(() => {
  for (const end of ends) end();
  mock.timers.reset();
});

it("switching chats tells the avatar, whatever the bot's voice setting", () => {
  const close = chatOpened("bot-a");
  noteInput();
  close();
  ends.push(chatOpened("bot-b"));
  assert.deepEqual(told, ["bot-a", "bot-b"]);
});

it("a chat that opens without anyone touching the page says nothing", () => {
  noteInput();
  mock.timers.tick(16_000);
  ends.push(chatOpened("bot-a"));
  assert.deepEqual(told, []);
});

it("the same bot is repeated only every few seconds", () => {
  ends.push(chatOpened("bot-a"));
  noteInput();
  noteInput();
  mock.timers.tick(6_000);
  noteInput();
  assert.deepEqual(told, ["bot-a", "bot-a"]);
});

it("beside another chat, the one written to counts", () => {
  ends.push(chatOpened("bot-a"), chatOpened("bot-b"));
  noteBotMessaged("bot-a");
  noteInput();
  assert.deepEqual(told, ["bot-a"]);
});
