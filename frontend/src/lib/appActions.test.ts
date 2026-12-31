import assert from "node:assert/strict";
import test from "node:test";
import { APP_ACTIONS, actionIconRef, findAppAction, isAppActionId } from "./appActions";
import type { AppActionDefinition } from "./appActionTypes";
import { ICONS, mergeSlashCommands, parseSlash } from "./slashCommands";
import { NAVIGATION_ICON_REFS } from "@/app/navigationIconRegistry";
import { testChat } from "@/app/appActions/testChat";

const actions: readonly AppActionDefinition[] = APP_ACTIONS;

test("app action registry: unique ids, lookups, and icons every binding surface can render", () => {
  const ids = actions.map((action) => action.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const action of actions) {
    assert.equal(isAppActionId(action.id), true);
    assert.equal(findAppAction(action.id), action);
    assert.ok(action.icon in ICONS, `${action.id} slash icon`);
    assert.ok((NAVIGATION_ICON_REFS as readonly string[]).includes(actionIconRef(action)), `${action.id} shortcut icon`);
  }
  for (const bad of ["nope", "", null, undefined, 3, { id: "message-bots" }]) {
    assert.equal(isAppActionId(bad), false);
    assert.equal(findAppAction(bad), null);
  }
});

test("every command name and alias is used once and can be typed", () => {
  const names = actions.flatMap(({ command }) => (command ? [command.name, ...(command.aliases ?? [])] : []));
  assert.equal(new Set(names.map((name) => name.toLowerCase())).size, names.length);
  for (const name of names) assert.ok(parseSlash(`/${name}`).exact, name);
});

test("a choice command lists its values, and every action runs or says why not", () => {
  for (const action of actions) {
    for (const arg of action.command?.args ?? []) assert.equal(arg.kind === "choice", !!arg.options, action.id);
  }
  const off = testChat({
    userId: null, backend: "codex", isPrivate: true, onSide: true, sideUnavailable: "no side", callUnavailable: "no call",
    hasVoice: false, voiceSet: false, memoryApplies: false, hasPersonas: false,
  });
  const refused = actions.filter((action) => action.unavailable?.(off)).map((action) => action.id);
  assert.deepEqual(refused, ["new-chat", "side-chat", "private-chat", "compact", "personas", "call", "speak-response", "voice", "schedule-prompt", "wakeups", "working-memory"]);
  for (const action of actions) assert.equal(action.unavailable?.(testChat()) ?? null, null, action.id);
});

test("adding one definition is all a new command needs", () => {
  const added: AppActionDefinition = {
    id: "test-only", scope: "chat", label: "Test only", description: "Says hi", icon: "Star", color: "text-cyan-300",
    command: { name: "hi", args: [{ name: "who", placeholder: "[who]", required: false }] },
    run: (ctx, { text }) => ctx.send(`hi ${text}`),
  };
  const row = mergeSlashCommands({ commands: [], removed: [] }, [...actions, added]).find((cmd) => cmd.trigger === "hi")!;
  assert.equal(row.title, "Test only");
  assert.equal(parseSlash("/hi all", [row]).argsText, "all");
  const chat = testChat();
  void added.run(chat, { text: "all" });
  assert.deepEqual(chat.calls, ["send hi all"]);
});
