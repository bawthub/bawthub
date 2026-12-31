import assert from "node:assert/strict";
import test from "node:test";
import {
  bindCommand,
  bindingHolds,
  BUILT_IN_SLASH_COMMANDS,
  commandNames,
  matchingChoices,
  mergeSlashCommands,
  parseSlash,
  promptLabel,
  resolveSlashOutcome,
  toSlashCommand,
} from "./slashCommands";
import type { SlashCommandRecord } from "@/lib/slashCommandRecords";

const record = (overrides: Partial<SlashCommandRecord>): SlashCommandRecord => ({
  id: "c1", trigger: "all", title: "Message bots", description: "", template: "",
  color: "text-cyan-300", icon: "Users", sortOrder: 0, ...overrides,
});
const builtIn = (trigger: string) => BUILT_IN_SLASH_COMMANDS.find((cmd) => cmd.trigger === trigger)!;

test("an action command runs its action with the trailing words", () => {
  const cmd = toSlashCommand(record({ actionId: "message-bots" }));
  assert.equal(cmd.actionId, "message-bots");
  assert.equal(promptLabel(cmd), "Runs: Message bots");
  assert.deepEqual(resolveSlashOutcome(cmd, "/all fix your tree", "run"),
    { kind: "action", actionId: "message-bots", text: "fix your tree", draft: "" });
  assert.deepEqual(resolveSlashOutcome(cmd, "/all", "insert"),
    { kind: "action", actionId: "message-bots", text: "", draft: "" });
});

test("/tour sends the words the server answers with the tour", () => {
  assert.deepEqual(resolveSlashOutcome(builtIn("tour"), "/tour", "run"), { kind: "send", text: "Show me around", draft: "" });
});

test("an action that takes no text leaves the message in the bar", () => {
  assert.deepEqual(resolveSlashOutcome(builtIn("limits"), "/lim half typed\nsecond line", "run", true),
    { kind: "action", actionId: "limits", text: "", draft: "half typed\nsecond line" });
});

test("a command picked over a message never takes that message as its words", () => {
  assert.deepEqual(resolveSlashOutcome(builtIn("side"), "/ half typed", "insert", true),
    { kind: "action", actionId: "side-chat", text: "", draft: "half typed" });
  assert.deepEqual(resolveSlashOutcome(builtIn("model"), "/ half typed", "insert", true),
    { kind: "insert", text: "/model \nhalf typed", caret: 7 });
});

test("the slash button lists every command over a half-typed message, and typing narrows it", () => {
  const cmds = BUILT_IN_SLASH_COMMANDS;
  assert.equal(parseSlash("/ half typed\nsecond line", cmds, true).matches.length, cmds.length);
  assert.equal(parseSlash("/lim half typed", cmds, true).matches[0].trigger, "limits");
  // Typed by hand, words after a slash are still a committed command.
  assert.deepEqual(parseSlash("/lim half typed", cmds).matches, []);
  assert.equal(parseSlash("/ half\ntyped", cmds).active, false);
});

test("/model keeps the message under it out of the value", () => {
  const parsed = parseSlash("/model opus\nhalf typed");
  assert.deepEqual([parsed.argsText, parsed.kept], ["opus", "half typed"]);
});

test("an action's name is still that action with lines written under it", () => {
  assert.deepEqual(resolveSlashOutcome(builtIn("wakeups"), "/wakeups\nhalf typed\nmore", "run"),
    { kind: "action", actionId: "wakeups", text: "", draft: "half typed\nmore" });
  assert.deepEqual(resolveSlashOutcome(builtIn("wakeups"), "/wakeups now\nhalf typed", "run"),
    { kind: "action", actionId: "wakeups", text: "", draft: "now\nhalf typed" });
  const model = parseSlash("/model\nhalf typed");
  assert.deepEqual([model.exact?.trigger, model.argsText, model.kept], ["model", "", "half typed"]);
  // A prompt command with a line break stays an ordinary message.
  assert.equal(parseSlash("/tail\nhalf typed").active, false);
});

test("a bound draft keeps its action when the name is removed or taken", () => {
  const custom = record({ id: "mine", trigger: "model", actionId: null, template: "my own model prompt" });
  const taken = mergeSlashCommands({ commands: [custom], removed: [] });
  const model = { name: "model", actionId: "model" as const };
  assert.equal(parseSlash("/model ", taken).exact?.id, "mine");
  assert.equal(parseSlash("/model ", bindCommand(taken, model)).exact?.actionId, "model");
  const removed = mergeSlashCommands({ commands: [], removed: ["direct-message"] });
  assert.deepEqual(commandNames(removed, "direct-message"), []);
  assert.deepEqual(commandNames(bindCommand(removed, { name: "m", actionId: "direct-message" }), "direct-message"), ["m"]);
  // Nothing to do while the name still runs it.
  assert.equal(bindCommand(BUILT_IN_SLASH_COMMANDS, model), BUILT_IN_SLASH_COMMANDS);
  assert.deepEqual(["/model", "/Model x", "/model\nx", "/models", "model"].map((draft) => bindingHolds(draft, model)), [true, true, true, false, false]);
});

test("an unknown stored action id degrades to a prompt command", () => {
  const cmd = toSlashCommand(record({ actionId: "retired-action", template: "hello " }));
  assert.equal(cmd.actionId, undefined);
  assert.deepEqual(resolveSlashOutcome(cmd, "/all world", "run"), { kind: "send", text: "hello world", draft: "" });
});

test("prompt commands keep insert, send and missing-arg behavior", () => {
  const [tail, fwd] = [builtIn("tail"), builtIn("fwd")];
  assert.equal(tail.actionId, undefined);
  assert.equal(promptLabel(tail), "self tail");
  assert.deepEqual(resolveSlashOutcome(tail, "/tail", "insert"), { kind: "insert", text: "self tail", caret: 9 });
  assert.deepEqual(resolveSlashOutcome(tail, "/tail", "run"), { kind: "send", text: "self tail", draft: "" });
  assert.deepEqual(resolveSlashOutcome(fwd, "/fwd vex", "run"), { kind: "insert", text: "self fwd vex", caret: 12 });
  assert.deepEqual(resolveSlashOutcome(fwd, "/fwd vex 10", "run"), { kind: "send", text: "self fwd vex 10", draft: "" });
});

test("a saved command takes its name from a built-in, whatever its case, and nothing else", () => {
  const own = mergeSlashCommands({ commands: [record({ trigger: "Limits", template: "mine" }), record({ id: "c2", trigger: "m", template: "mm" })], removed: [] });
  assert.equal(parseSlash("/limits", own).exact?.template, "mine");
  assert.equal(own.filter((cmd) => cmd.trigger.toLowerCase() === "limits").length, 1);
  assert.deepEqual(commandNames(own, "direct-message"), ["msg"]);
  assert.deepEqual(commandNames(BUILT_IN_SLASH_COMMANDS, "direct-message"), ["msg", "m"]);
  // Saved commands lead, in their own order.
  assert.deepEqual(own.slice(0, 2).map((cmd) => cmd.trigger), ["Limits", "m"]);
});

test("a removed built-in stays away under every name", () => {
  const left = mergeSlashCommands({ commands: [record({ trigger: "fresh", actionId: "new-chat" })], removed: ["new-chat", "direct-message"] });
  assert.equal(parseSlash("/new", left).exact, null);
  assert.equal(parseSlash("/m", left).exact, null);
  assert.equal(parseSlash("/fresh", left).exact?.actionId, "new-chat");
});

test("choices match on their name or id, best first, and keep their order when nothing is typed", () => {
  const choices = [{ value: "1", label: "Big Opus" }, { value: "2", label: "Opus" }, { value: "3", label: "Sonnet", aliases: ["claude-s"] }];
  assert.deepEqual(matchingChoices(choices, "").map((c) => c.value), ["1", "2", "3"]);
  assert.deepEqual(matchingChoices(choices, "OPUS ").map((c) => c.value), ["2", "1"]);
  assert.deepEqual(matchingChoices(choices, "claude").map((c) => c.value), ["3"]);
  assert.deepEqual(matchingChoices(choices, "1"), []);
});
