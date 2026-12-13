import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * TASK-3178 ratchet: the chat is streaming-first. It reads history from the DB
 * only on page load (or scope/thread open), app:resync recovery, scroll
 * pagination and explicit user actions, never on a send or on a stream
 * starting or ending.
 *
 * Every `loadRecentHistory(` call and `/api/chat/history?` fetch in app/chat
 * is counted per file. A new call site fails until it is listed here with its
 * reason; a removed one fails until its count drops, so the list only shrinks.
 */

const CHAT = fileURLToPath(new URL("..", import.meta.url));
const SITE = /\bloadRecentHistory\(|\/api\/chat\/history\?/g;

const ALLOW: Record<string, { count: number; reason: string }> = {
  "history/useChatHistory.ts": { count: 8, reason: "the fetch itself; scope/thread open, anchored-window exit, unloaded history under a live stream" },
  "history/useHistoryPagination.ts": { count: 2, reason: "scroll-up pagination (with its unfiltered fallback)" },
  "history/useLongGapHistoryRebase.ts": { count: 1, reason: "app:resync after a long gap: authoritative tail rebase" },
  "history/useRestartHistoryRecovery.ts": { count: 1, reason: "recovery after a backend restart drops the stream" },
  "history/useFollowLatest.ts": { count: 1, reason: "user action: jump from an anchored window to the latest messages" },
  "stream/recoverDroppedAgentReply.ts": { count: 1, reason: "recovery: an agent reply whose stream was lost" },
  "turns/useTurnComplete.ts": { count: 1, reason: "recovery: turn ended without a delivered stream, or failed" },
  "ComposerSubmitAction.tsx": { count: 2, reason: "user action: the reload button" },
  "StatusActionsPopover.tsx": { count: 1, reason: "user action: refresh" },
  "ChatUIBody.tsx": { count: 1, reason: "persona switch changes the transcript scope" },
  "BubbleTranscript.tsx": { count: 1, reason: "opening the floating bubble transcript" },
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|browser)\.tsx?$/.test(name) ? [path] : [];
  });
}

test("chat history DB reads stay on the TASK-3178 allowlist", () => {
  const found: Record<string, number> = {};
  for (const path of sources(CHAT)) {
    const count = (readFileSync(path, "utf8").match(SITE) ?? []).length;
    if (count) found[relative(CHAT, path).split("\\").join("/")] = count;
  }
  const expected = Object.fromEntries(Object.entries(ALLOW).map(([rel, entry]) => [rel, entry.count]));
  assert.deepEqual(found, expected,
    "Chat history reads changed. The stream keeps the transcript current: never reload history on a send, "
    + "a stream start/end or turn_complete. Add a site only for page load, app:resync, pagination, "
    + "thread open or an explicit user action, with its reason; lower counts when you remove one.");
});

test("no timer-gated background history sync", () => {
  const text = readFileSync(join(CHAT, "history/useChatHistory.ts"), "utf8");
  assert.doesNotMatch(text, /BACKGROUND_SYNC_COOLDOWN|Date\.now\(\)\s*-\s*lastSync/);
});
