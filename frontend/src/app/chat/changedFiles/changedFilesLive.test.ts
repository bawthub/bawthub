import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  applyChangedFilesChanged,
  eventTargetsConversation,
  keepNewerChangedFiles,
  assembleChangedFilesChunk,
  parseChangedFilesChanged,
} from "./changedFilesLive";
import { QueryClient } from "@tanstack/react-query";
import { applyChangedFilesFrame } from "./useChangedFilesLiveSync";
import type { ConversationChangedFilesResult, ConversationChangedFilesSummary } from "./types";

const scope = (turnIds: string[], total: number): ConversationChangedFilesSummary => ({
  turn_id: turnIds.at(-1) ?? "", turn_ids: turnIds, files: [], total_files: total,
  total_additions: 0, total_deletions: 0,
});
const frame = (over: Record<string, unknown> = {}) => ({
  _type: "changed_files_changed", bot_id: "bot-a", user_id: "user-a", session_id: "s1",
  active: true, at: 20, summary: scope(["t1", "t2"], 0), other_summary: scope(["t1"], 0), ...over,
});
const cached = (sessionId: string, asOf: number): ConversationChangedFilesResult => ({
  sessionId, summary: scope(["t1"], 2), otherSummary: scope([], 0), asOf,
});

test("TASK-3207: a frame replaces the conversation's list with its rows (commit clears the dock)", () => {
  const event = parseChangedFilesChanged(frame())!;
  const next = applyChangedFilesChanged(cached("s1", 10), event);
  assert.ok(next);
  assert.equal(next.summary.total_files, 0);
  assert.deepEqual(next.summary.turn_ids, ["t1", "t2"]);
  assert.equal(next.asOf, 20);
});

test("TASK-3207: an older replay changes nothing", () => {
  const current = cached("s1", 30);
  assert.equal(applyChangedFilesChanged(current, parseChangedFilesChanged(frame())!), current);
  assert.equal(parseChangedFilesChanged({ ...frame({ reload: true }), summary: undefined }), null);
});

test("TASK-3207: malformed frames are ignored", () => {
  assert.equal(parseChangedFilesChanged({ ...frame(), at: "x" }), null);
  assert.equal(parseChangedFilesChanged({ ...frame(), _type: "state_changed" }), null);
  assert.equal(parseChangedFilesChanged({ ...frame(), summary: { files: "x" } }), null);
  assert.equal(parseChangedFilesChanged({ ...frame(), session_id: 1 }), null);
});

test("TASK-3207: which cache a frame targets", () => {
  const event = parseChangedFilesChanged(frame())!;
  // Explicit sessions match only themselves.
  assert.equal(eventTargetsConversation("s1", undefined, event), true);
  assert.equal(eventTargetsConversation("s2", cached("s1", 1), event), false);
  // A continuous view matches what it shows, or a new active session with files.
  assert.equal(eventTargetsConversation(null, cached("s1", 1), event), true);
  assert.equal(eventTargetsConversation(null, cached("old", 1), event), true);
  const emptyNew = parseChangedFilesChanged(frame({ summary: scope([], 0) }))!;
  assert.equal(eventTargetsConversation(null, cached("old", 1), emptyNew), false, "/new keeps the old pending files");
  const archived = parseChangedFilesChanged(frame({ active: false }))!;
  assert.equal(eventTargetsConversation(null, cached("old", 1), archived), false);
});

test("TASK-3207: a read older than a cached frame keeps the frame", () => {
  const streamed = cached("s1", 30);
  assert.equal(keepNewerChangedFiles(cached("s1", 20), streamed), streamed);
  const fresh = cached("s1", 40);
  assert.equal(keepNewerChangedFiles(fresh, streamed), fresh);
  assert.equal(keepNewerChangedFiles(fresh, undefined), fresh);
});

test("codex B3: a slow read of the old session never moves a continuous view back", () => {
  const newActive = cached("new-session", 200);
  assert.equal(keepNewerChangedFiles(cached("old-session", 100), newActive), newActive);
  // Nor does an older frame for another session.
  const stale = parseChangedFilesChanged(frame({ session_id: "old-session", at: 150 }))!;
  assert.equal(applyChangedFilesChanged(newActive, stale), newActive);
});

test("codex B4: a cut history keeps the older entries this window holds", () => {
  const entry = (turn: string, path: string) => ({ turn_id: turn, repo_key: "r", path }) as never;
  const current: ConversationChangedFilesResult = {
    ...cached("s1", 10), summary: { ...scope(["t1"], 1), history_files: [entry("t1", "a"), entry("t1", "b")] },
  };
  const event = parseChangedFilesChanged(frame({
    summary: { ...scope(["t1", "t2"], 1), history_files: [entry("t1", "b"), entry("t2", "c")], history_truncated: true },
  }))!;
  const next = applyChangedFilesChanged(current, event);
  assert.ok(next);
  assert.deepEqual(next.summary.history_files!.map((f) => f.path), ["a", "b", "c"]);
  assert.equal("history_truncated" in next.summary, false);
});

const chunked = (event: Record<string, unknown>, size: number) => {
  const body = JSON.stringify(event);
  const parts: string[] = [];
  for (let i = 0; i < body.length; i += size) parts.push(body.slice(i, i + size));
  return parts.map((data, index) => ({
    _type: "changed_files_changed", bot_id: event.bot_id, user_id: event.user_id,
    session_id: event.session_id, at: event.at, chunk: { id: `c-${event.at}`, index, count: parts.length }, data,
  }));
};

test("codex r2: an oversized pending list arrives in chunks and is applied without any read", () => {
  const client = new QueryClient();
  const key = ["conversation-changed-files", "bot-a", "user-a", "s1"];
  client.setQueryData(key, cached("s1", 10));
  let invalidations = 0;
  const original = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((...a: Parameters<typeof original>) => { invalidations += 1; return original(...a); }) as typeof client.invalidateQueries;
  const big = frame({ at: 50, summary: { ...scope(["t1", "t2"], 900), files: Array.from({ length: 900 }, (_, i) => ({ path: `f${i}` })) } });
  const parts = chunked(big, 4096);
  assert.ok(parts.length > 2);
  for (const part of parts.slice(0, -1)) {
    applyChangedFilesFrame(client, part);
    assert.equal(client.getQueryData<ConversationChangedFilesResult>(key)!.asOf, 10, "nothing applies until the last chunk");
  }
  applyChangedFilesFrame(client, parts.at(-1));
  const data = client.getQueryData<ConversationChangedFilesResult>(key)!;
  assert.equal(data.asOf, 50);
  assert.equal(data.summary.files.length, 900);
  assert.equal(invalidations, 0, "no hint-triggered GET");
  client.clear();
});

test("codex r2: chunks of two updates in a row both apply, the newest wins", () => {
  const client = new QueryClient();
  const key = ["conversation-changed-files", "bot-a", "user-a", "s1"];
  client.setQueryData(key, cached("s1", 10));
  for (const part of chunked(frame({ at: 200, summary: scope(["t1"], 7) }), 64)) applyChangedFilesFrame(client, part);
  assert.equal(client.getQueryData<ConversationChangedFilesResult>(key)!.summary.total_files, 7);
  for (const part of chunked(frame({ at: 300, summary: scope(["t1", "t2"], 3) }), 64)) applyChangedFilesFrame(client, part);
  const data = client.getQueryData<ConversationChangedFilesResult>(key)!;
  assert.equal(data.asOf, 300);
  assert.equal(data.summary.total_files, 3);
  client.clear();
});

test("codex r2: malformed chunks are dropped, plain frames pass through", () => {
  const plain = frame();
  assert.equal(assembleChangedFilesChunk(plain), plain);
  assert.equal(assembleChangedFilesChunk({ ...plain, chunk: { id: "x", index: 3, count: 2 }, data: "" }), null);
  const [first] = chunked(frame({ at: 7 }), 100);
  assert.equal(assembleChangedFilesChunk(first), null, "incomplete bodies apply nothing");
  assert.equal(assembleChangedFilesChunk({ ...first, chunk: { ...first.chunk, count: 99 } }), null, "count mismatch");
});

test("codex B5: frames update a chat's cache while it is closed", () => {
  const client = new QueryClient();
  const key = ["conversation-changed-files", "bot-a", "user-a", "active"];
  client.setQueryData(key, cached("s1", 10)); // no observer: the chat is closed
  applyChangedFilesFrame(client, frame());
  const data = client.getQueryData<ConversationChangedFilesResult>(key)!;
  assert.equal(data.asOf, 20);
  assert.equal(data.summary.total_files, 0);
  // Other users' and other bots' caches are untouched.
  const other = ["conversation-changed-files", "bot-b", "user-a", "active"];
  client.setQueryData(other, cached("s1", 10));
  applyChangedFilesFrame(client, frame({ at: 30 }));
  assert.equal(client.getQueryData<ConversationChangedFilesResult>(other)!.asOf, 10);
  client.clear();
});

test("TASK-3207: the conversation query re-reads only on resync, never per turn, turn end or focus", () => {
  const src = readFileSync(new URL("./useConversationChangedFiles.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /app:turn-complete|refetchOnWindowFocus|revision|refetchInterval/);
  assert.match(src, /staleTime: Infinity/);
  const sync = readFileSync(new URL("./useChangedFilesLiveSync.ts", import.meta.url), "utf8");
  assert.match(sync, /onAppResync\(/);
  // codex r2: a frame never asks for a read; only app:resync invalidates.
  assert.equal(sync.match(/invalidateQueries/g)?.length, 1);
});
