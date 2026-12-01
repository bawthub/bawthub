import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isAgentBot, visibleBots, type BotRecord } from "./useBots";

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
