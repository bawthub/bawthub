import assert from "node:assert/strict";
import test from "node:test";
import { missingTurnLogs } from "./missingTurnLogs";
import type { Message } from "../useChatStore";
import type { TurnLogRecord } from "./turnLogMessages";

const user = (id: string, content: string): Message => ({ id, role: "user", content });
const turn = (id: string, prompt: string, trigger?: string): TurnLogRecord => ({
  id, user_prompt: prompt, trigger_message_id: trigger, response_preview: "answer",
});

test("canonical trigger or exact legacy prompt in fetched history suppresses hydration", () => {
  const turns = [
    turn("canonical", "different rendering", "canonical-user"),
    turn("legacy", " legacy prompt "),
    turn("missing", "new prompt", "missing-user"),
  ];
  assert.deepEqual(missingTurnLogs(turns, [
    user("canonical-user", "rendered"), user("legacy-user", "legacy prompt"),
  ], []).map(t => t.id), ["missing"]);
});

test("live-store triggers and exact prompt content suppress hydration even with empty history", () => {
  assert.deepEqual(missingTurnLogs([
    turn("canonical", "different", "live-user"), turn("legacy", "live prompt"),
  ], [], [user("live-user", "live prompt")]), []);
});

test("known trigger without an assistant never authorizes assistant-only reconstruction", () => {
  assert.deepEqual(missingTurnLogs([turn("active", "prompt", "active-user")],
    [user("active-user", "prompt")], []), []);
});

test("nonempty-history duplicate prompts choose the same oldest reconstruction", () => {
  const turns = [turn("new", "same", "new-user"), turn("old", "same", "old-user")];
  assert.deepEqual(missingTurnLogs(turns, [user("history", "other")], []).map(t => t.id), ["old"]);
});

test("empty history retains duplicate-prompt and response-only backlog behavior", () => {
  const turns = [turn("new", "same"), turn("old", "same"), turn("response-only", "")];
  assert.deepEqual(missingTurnLogs(turns, [], []), turns);
  assert.deepEqual(missingTurnLogs([turn("response-only", "")], [user("history", "other")], []), []);
});

test("a turn whose trigger was hidden is never resurrected, with or without history", () => {
  const hidden = { ...turn("hidden", "hidden prompt", "hidden-user"), trigger_hidden: true };
  const visible = turn("visible", "visible prompt", "visible-user");
  assert.deepEqual(missingTurnLogs([hidden, visible], [user("history", "other")], []).map(t => t.id), ["visible"]);
  assert.deepEqual(missingTurnLogs([hidden, visible], [], []).map(t => t.id), ["visible"]);
});

test("selection neither mutates turns nor drops summaries needed for metadata", () => {
  const turns = [turn("first", "same"), turn("second", "same")];
  const copy = structuredClone(turns);
  missingTurnLogs(turns, [user("history", "same")], []);
  assert.deepEqual(turns, copy);
});

test("a delivery that failed before it ran is not rebuilt as an authorless bubble", () => {
  const failed = { ...turn("turn-delivery-abc", "[Scheduled wake-up]"), status: "error" };
  const userFailed = { ...turn("turn-user-1", "typed prompt"), status: "error" };
  const delivered = { ...turn("turn-delivery-ok", "handoff"), status: "ok" };
  assert.deepEqual(missingTurnLogs([failed, userFailed, delivered], [user("history", "other")], [])
    .map(t => t.id), ["turn-user-1", "turn-delivery-ok"]);
});
