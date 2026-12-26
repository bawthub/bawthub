import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SLASH_COMMANDS,
  promptLabel,
  resolveSlashOutcome,
  toSlashCommand,
} from "./slashCommands";
import type { SlashCommandRecord } from "@/lib/slashCommandRecords";

const record = (overrides: Partial<SlashCommandRecord>): SlashCommandRecord => ({
  id: "c1", trigger: "all", title: "Message bots", description: "", template: "",
  color: "text-cyan-300", icon: "Users", sortOrder: 0, ...overrides,
});

test("an action command runs its action with the trailing words as prefill", () => {
  const cmd = toSlashCommand(record({ actionId: "message-bots" }));
  assert.equal(cmd.actionId, "message-bots");
  assert.equal(promptLabel(cmd), "Runs: Message bots");
  assert.deepEqual(resolveSlashOutcome(cmd, "/all fix your tree", "run"),
    { kind: "action", actionId: "message-bots", text: "fix your tree" });
  assert.deepEqual(resolveSlashOutcome(cmd, "/all", "insert"),
    { kind: "action", actionId: "message-bots", text: "" });
});

test("an unknown stored action id degrades to a prompt command", () => {
  const cmd = toSlashCommand(record({ actionId: "retired-action", template: "hello " }));
  assert.equal(cmd.actionId, undefined);
  assert.deepEqual(resolveSlashOutcome(cmd, "/all world", "run"), { kind: "send", text: "hello world" });
});

test("prompt commands keep insert, send and missing-arg behavior", () => {
  const [tail, , fwd] = DEFAULT_SLASH_COMMANDS;
  assert.equal(tail.actionId, undefined);
  assert.equal(promptLabel(tail), "self tail");
  assert.deepEqual(resolveSlashOutcome(tail, "/tail", "insert"), { kind: "insert", text: "self tail" });
  assert.deepEqual(resolveSlashOutcome(tail, "/tail", "run"), { kind: "send", text: "self tail" });
  assert.deepEqual(resolveSlashOutcome(fwd, "/fwd vex", "run"), { kind: "insert", text: "self fwd vex" });
  assert.deepEqual(resolveSlashOutcome(fwd, "/fwd vex 10", "run"), { kind: "send", text: "self fwd vex 10" });
});
