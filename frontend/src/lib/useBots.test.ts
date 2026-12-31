import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient } from "@tanstack/react-query";
import { applyBotProfileChanged, BOTS_QUERY_KEY, isAgentBot, visibleBots, type BotRecord } from "./useBots";

// Agent-bot pickers that once copied the rule inline, without trimming (TASK-1352).
const AGENT_PICKERS = [
  "app/(app)/(dashboard)/tasks/_components/BotSelector.tsx",
  "app/(app)/(dashboard)/tasks/_components/ReviewPanel.tsx",
  "app/(app)/(dashboard)/repos/actions/WorkspaceCommitDialog.tsx",
  "app/_components/DispatchNoteDialog.tsx",
];

test("agent-bot pickers filter with the shared isAgentBot rule", () => {
  for (const file of AGENT_PICKERS) {
    const text = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
    assert.match(text, /\.filter\(isAgentBot\)/, `${file} should filter with isAgentBot`);
    assert.doesNotMatch(text, /agent_backend\s*!==\s*"default"/, `${file} copies the agent-bot rule`);
  }
});

test("isAgentBot: a named backend is an agent", () => {
  assert.equal(isAgentBot({ agent_backend: "claude-code" }), true);
  assert.equal(isAgentBot({ agent_backend: " codex " }), true);
});

test("isAgentBot: missing, blank and 'default' backends are not agents", () => {
  for (const agent_backend of [undefined, null, "", "   ", "default", " default "]) {
    assert.equal(isAgentBot({ agent_backend }), false, JSON.stringify(agent_backend));
  }
  assert.equal(isAgentBot(null), false);
  assert.equal(isAgentBot(undefined), false);
});

test("visibleBots: lists hide inactive bots unless the caller opts in", () => {
  const bots: BotRecord[] = [
    { slug: "byte", name: "Byte", tags: [] },
    { slug: "dormant", name: "Dormant", tags: ["coder", "inactive"] },
    { slug: "secret", name: "Secret", tags: ["private"] },
    { slug: "blind", name: "Blind", tags: null },
  ];
  assert.deepEqual(visibleBots(bots).map((bot) => bot.slug), ["byte", "secret", "blind"]);
  assert.deepEqual(visibleBots(bots, { includeInactive: false }).map((bot) => bot.slug), ["byte", "secret", "blind"]);
  assert.equal(visibleBots(bots, { includeInactive: true }), bots);
});

test("a portrait change goes into the roster from its event; any other change reads the roster again", () => {
  const client = new QueryClient();
  const roster = () => client.getQueryData<BotRecord[]>(BOTS_QUERY_KEY)!.map((bot) => bot.portrait);
  const stale = () => client.getQueryState(BOTS_QUERY_KEY)!.isInvalidated;
  client.setQueryData<BotRecord[]>(BOTS_QUERY_KEY, [{ slug: "alpha", name: "Alpha" }, { slug: "beta", name: "Beta", portrait: "b1" }]);
  applyBotProfileChanged(client, { bot_id: "alpha", identity: { name: "Alpha" }, portrait: "a1" });
  assert.deepEqual(roster(), ["a1", "b1"]);
  applyBotProfileChanged(client, { bot_id: "beta", portrait: null });
  assert.deepEqual(roster(), ["a1", null]);
  assert.equal(stale(), false);
  applyBotProfileChanged(client, { bot_id: "alpha", identity: { name: "Alpha 2" } });
  assert.equal(stale(), true);
  client.clear();
});
