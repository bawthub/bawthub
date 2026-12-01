import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { TaskAssociationList } from "./taskConversationStore";
import {
  loadTaskConversationContext,
  MAX_TASK_CONTEXT_TURNS,
  TASK_CHANGED_FILES_CHUNK_SIZE,
  TaskConversationContextError,
} from "./taskConversationContext";

function turnId(): string {
  return `turn-${randomUUID().replaceAll("-", "")}`;
}

function linkedTurn(triggerMessageId: string, linkedTurnId: string | null, index: number) {
  return {
    id: `link-${index}`,
    taskSessionId: "task-session",
    triggerMessageId,
    turnId: linkedTurnId,
    source: "AGENT" as const,
    linkedAt: new Date(Date.parse("2026-08-02T12:00:00.000Z") + index * 60_000),
  };
}

function associationFixture(input: {
  taskId?: string;
  sessions: Array<{
    sessionId: string;
    userId?: string;
    botId?: string;
    isPrimary?: boolean;
    turns: ReturnType<typeof linkedTurn>[];
  }>;
}): TaskAssociationList {
  const taskId = input.taskId ?? "task-id";
  return {
    task: { id: taskId, shortId: "TASK-703" },
    continuationSessionId: input.sessions[0]?.sessionId ?? null,
    sessions: input.sessions.map((session, index) => ({
      id: `task-session-${index}`,
      taskId,
      sessionId: session.sessionId,
      botId: session.botId ?? "loopy",
      userId: session.userId ?? "operator",
      isPrimary: session.isPrimary ?? index === 0,
      source: "AGENT",
      linkedAt: new Date(`2026-08-02T10:0${index}:00.000Z`),
      lastUsedAt: new Date(`2026-08-02T11:0${index}:00.000Z`),
      turns: session.turns.map((turn) => ({
        ...turn,
        taskSessionId: `task-session-${index}`,
      })),
    })),
  };
}

function uniqueResolutions(
  taskId: string,
  triggerMessageIds: readonly string[],
  sameUserAmbiguous: ReadonlySet<string> = new Set(),
  crossUserAmbiguous: ReadonlySet<string> = new Set(),
) {
  return {
    byTriggerMessageId: Object.fromEntries(triggerMessageIds.map((id) => {
      const task = { id: taskId, shortId: "TASK-703" };
      const baseMatch = {
        task,
        session: {
          id: "task-session",
          sessionId: randomUUID(),
          botId: "loopy",
          userId: "operator",
          isPrimary: true,
        },
        turn: { id: `link-${id}`, triggerMessageId: id, turnId: null },
      };
      const isAmbiguous = sameUserAmbiguous.has(id) || crossUserAmbiguous.has(id);
      const otherTask = { id: "other-task", shortId: "TASK-999" };
      const matches = isAmbiguous
        ? [baseMatch, {
            ...baseMatch,
            task: otherTask,
            session: {
              ...baseMatch.session,
              id: "other-task-session",
              userId: crossUserAmbiguous.has(id) ? "other-user" : "operator",
            },
          }]
        : [baseMatch];
      return [id, isAmbiguous
        ? { status: "ambiguous" as const, tasks: [task, otherTask], matches }
        : { status: "unique" as const, task, matches }];
    })),
    byTurnId: {},
  };
}

function summary(turn: string, path: string, additions = 1) {
  return {
    turn_id: turn,
    files: [{
      turn_id: turn,
      repo_key: "bawthub",
      repo_label: "BawtHub",
      path,
      old_path: null,
      change_kind: "modified",
      additions,
      deletions: 0,
      binary: false,
      truncated: false,
      has_content: true,
      content_type: "text/typescript",
    }],
    total_files: 1,
    total_additions: additions,
    total_deletions: 0,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function identityResponse(
  init?: RequestInit,
  identity: (id: string) => unknown = (id) => ({ id, bot_id: "loopy", user_id: "operator" }),
): Response {
  assert.equal(init?.method, "POST");
  const ids = JSON.parse(String(init?.body)).turn_ids as string[];
  return jsonResponse({ by_turn: Object.fromEntries(ids.map((id) => [id, identity(id)])) });
}

function upstreamFetch(input: string | URL | Request, summaries: Record<string, unknown>, init?: RequestInit): Response {
  const url = new URL(String(input));
  if (url.pathname === "/v1/turn-changed-files") {
    return jsonResponse({ by_message: summaries });
  }
  assert.equal(url.pathname, "/v1/turn-logs/identities", "never expand a full debug turn");
  return identityResponse(init);
}

test("aggregates exact linked turns across sessions without collapsing repeated paths", async () => {
  const triggerA = randomUUID();
  const triggerB = randomUUID();
  const triggerNoChanges = randomUUID();
  const triggerMissing = randomUUID();
  const turnA = turnId();
  const turnB = turnId();
  const noChangesTurn = turnId();
  const associations = associationFixture({
    sessions: [
      {
        sessionId: randomUUID(),
        turns: [
          linkedTurn(triggerA, turnA, 1),
          linkedTurn(triggerNoChanges, noChangesTurn, 2),
          linkedTurn(triggerMissing, null, 3),
        ],
      },
      {
        sessionId: randomUUID(),
        isPrimary: false,
        turns: [linkedTurn(triggerB, turnB, 4)],
      },
      {
        sessionId: randomUUID(),
        userId: "other-user",
        isPrimary: false,
        turns: [linkedTurn(randomUUID(), turnId(), 5)],
      },
    ],
  });
  let requestedIds: string[] = [];

  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async () => associations,
    resolveAssociations: async ({ triggerMessageIds = [] }) =>
      uniqueResolutions(associations.task.id, triggerMessageIds, new Set([triggerB])),
    resolveLlmBaseUrl: async () => "http://llm-bawt.test",
    fetchImpl: (async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/turn-changed-files") {
        requestedIds = url.searchParams.getAll("message_ids");
      }
      return upstreamFetch(input, {
        [triggerA]: summary(turnA, "frontend/server/index.ts", 2),
        [triggerB]: summary(turnB, "frontend/server/index.ts", 3),
      }, init);
    }) as typeof fetch,
  });

  assert.equal(result.sessions.length, 2, "another user's association must not be exposed");
  assert.deepEqual(new Set(requestedIds), new Set([
    triggerA,
    triggerB,
    triggerNoChanges,
    triggerMissing,
  ]));
  assert.equal(result.sessions[0].turns[0].changedFilesStatus, "available");
  assert.equal(result.sessions[0].turns[1].changedFilesStatus, "no_changes");
  assert.equal(result.sessions[0].turns[2].changedFilesStatus, "missing_provenance");
  assert.equal(result.sessions[1].turns[0].associationStatus, "ambiguous");
  assert.deepEqual(result.sessions[1].turns[0].ambiguousTaskRefs, ["TASK-703", "TASK-999"]);
  assert.equal(result.sessions[0].turns[0].changedFiles?.files[0].path, "frontend/server/index.ts");
  assert.equal(result.sessions[1].turns[0].changedFiles?.files[0].path, "frontend/server/index.ts");
  assert.notEqual(
    result.sessions[0].turns[0].changedFiles?.turn_id,
    result.sessions[1].turns[0].changedFiles?.turn_id,
    "the same path in separate turns must stay separate",
  );
  assert.equal(result.partial, false);
});

test("chunks unique trigger IDs and preserves useful partial failures", async () => {
  const triggers = Array.from({ length: TASK_CHANGED_FILES_CHUNK_SIZE + 2 }, () => randomUUID());
  const turns = triggers.map((trigger, index) => linkedTurn(trigger, turnId(), index));
  const associations = associationFixture({
    sessions: [{ sessionId: randomUUID(), turns }],
  });
  const calls: string[][] = [];

  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async () => associations,
    resolveAssociations: async ({ triggerMessageIds = [] }) =>
      uniqueResolutions(associations.task.id, triggerMessageIds),
    resolveLlmBaseUrl: async () => "http://llm-bawt.test",
    fetchImpl: (async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname !== "/v1/turn-changed-files") {
        assert.equal(url.pathname, "/v1/turn-logs/identities");
        return identityResponse(init);
      }
      const ids = url.searchParams.getAll("message_ids");
      calls.push(ids);
      if (ids.length < TASK_CHANGED_FILES_CHUNK_SIZE) {
        return jsonResponse({ error: "temporary" }, 503);
      }
      return jsonResponse({ by_message: { [ids[0]]: summary(turns[0].turnId!, "first.ts") } });
    }) as typeof fetch,
  });

  assert.deepEqual(calls.map((ids) => ids.length).sort((a, b) => b - a), [50, 2]);
  assert.equal(result.partial, true);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].affectedTurns, 2);
  assert.equal(result.sessions[0].turns[0].changedFilesStatus, "available");
  assert.equal(result.sessions[0].turns[TASK_CHANGED_FILES_CHUNK_SIZE].changedFilesStatus, "unavailable");
  assert.equal(result.sessions[0].turns[TASK_CHANGED_FILES_CHUNK_SIZE + 1].changedFilesStatus, "unavailable");
});

test("does not expose cross-user ambiguity or accept a cross-owner changed-file turn", async () => {
  const trigger = randomUUID();
  const linkedTurnId = turnId();
  const foreignTurnId = turnId();
  const associations = associationFixture({
    sessions: [{ sessionId: randomUUID(), turns: [linkedTurn(trigger, linkedTurnId, 1)] }],
  });
  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async () => associations,
    resolveAssociations: async ({ triggerMessageIds = [] }) =>
      uniqueResolutions(
        associations.task.id,
        triggerMessageIds,
        new Set(),
        new Set([trigger]),
      ),
    resolveLlmBaseUrl: async () => "http://llm-bawt.test",
    fetchImpl: (async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/turn-changed-files") {
        return jsonResponse({ by_message: { [trigger]: summary(foreignTurnId, "foreign.ts") } });
      }
      return identityResponse(init, (id) => ({
        id,
        bot_id: id === foreignTurnId ? "other-bot" : "loopy",
        user_id: id === foreignTurnId ? "other-user" : "operator",
      }));
    }) as typeof fetch,
  });

  const turn = result.sessions[0].turns[0];
  assert.equal(turn.associationStatus, "unique");
  assert.deepEqual(turn.ambiguousTaskRefs, []);
  assert.equal(turn.changedFiles, null);
  assert.equal(turn.changedFilesStatus, "missing_provenance");
  assert.equal(turn.turnIdMismatch, true);
});

test("keeps an absent upstream turn as missing provenance rather than no changes", async () => {
  const trigger = randomUUID();
  const missingTurnId = turnId();
  const associations = associationFixture({
    sessions: [{ sessionId: randomUUID(), turns: [linkedTurn(trigger, missingTurnId, 1)] }],
  });
  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async () => associations,
    resolveAssociations: async ({ triggerMessageIds = [] }) =>
      uniqueResolutions(associations.task.id, triggerMessageIds),
    resolveLlmBaseUrl: async () => "http://llm-bawt.test",
    fetchImpl: (async (input, init) => {
      const url = new URL(String(input));
      return url.pathname === "/v1/turn-changed-files"
        ? jsonResponse({ by_message: {} })
        : identityResponse(init, () => null);
    }) as typeof fetch,
  });
  assert.equal(result.sessions[0].turns[0].changedFilesStatus, "missing_provenance");
  assert.equal(result.partial, false);
});

test("deduplicates duplicate trigger links before batching but retains each linked turn", async () => {
  const trigger = randomUUID();
  const canonicalTurn = turnId();
  const associations = associationFixture({
    sessions: [
      { sessionId: randomUUID(), turns: [linkedTurn(trigger, canonicalTurn, 1)] },
      { sessionId: randomUUID(), isPrimary: false, turns: [linkedTurn(trigger, canonicalTurn, 2)] },
    ],
  });
  let queryCount = 0;
  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async () => associations,
    resolveAssociations: async ({ triggerMessageIds = [] }) =>
      uniqueResolutions(associations.task.id, triggerMessageIds),
    resolveLlmBaseUrl: async () => "http://llm-bawt.test",
    fetchImpl: (async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/turn-changed-files") {
        queryCount = url.searchParams.getAll("message_ids").length;
      }
      return upstreamFetch(input, { [trigger]: summary(canonicalTurn, "same.ts") }, init);
    }) as typeof fetch,
  });

  assert.equal(queryCount, 1);
  assert.equal(result.sessions[0].turns.length, 1);
  assert.equal(result.sessions[1].turns.length, 1);
});

test("500 missing summaries use ten changed-file requests and one identity-only batch", async () => {
  const triggers = Array.from(
    { length: MAX_TASK_CONTEXT_TURNS },
    () => randomUUID(),
  );
  const turns = triggers.map((trigger, index) => linkedTurn(trigger, turnId(), index));
  const associations = associationFixture({
    sessions: [{ sessionId: randomUUID(), turns }],
  });
  let changedFileRequests = 0;
  const identityBatches: string[][] = [];

  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async (taskRef, userId) => {
      assert.equal(taskRef, "TASK-703");
      assert.equal(userId, "operator", "push the authenticated scope into the store");
      return associations;
    },
    resolveAssociations: async ({ triggerMessageIds = [] }) =>
      uniqueResolutions(associations.task.id, triggerMessageIds),
    resolveLlmBaseUrl: async () => "http://llm-bawt.test",
    fetchImpl: (async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/turn-changed-files") {
        changedFileRequests++;
        return jsonResponse({ by_message: {} });
      }
      assert.equal(url.pathname, "/v1/turn-logs/identities");
      identityBatches.push(JSON.parse(String(init?.body)).turn_ids);
      return identityResponse(init);
    }) as typeof fetch,
  });

  assert.equal(result.partial, false);
  assert.equal(result.sessions[0].turns.length, turns.length);
  assert.equal(changedFileRequests, 10);
  assert.deepEqual(identityBatches, [turns.map((turn) => turn.turnId)]);
  assert.ok(result.sessions[0].turns.every((turn) => turn.changedFilesStatus === "no_changes"));
});

test("rejects task histories over the documented linked-turn limit", async () => {
  const associations = associationFixture({
    sessions: [{
      sessionId: randomUUID(),
      turns: Array.from({ length: MAX_TASK_CONTEXT_TURNS + 1 }, (_, index) =>
        linkedTurn(randomUUID(), turnId(), index)),
    }],
  });
  await assert.rejects(
    loadTaskConversationContext("TASK-703", "operator", {
      listAssociations: async () => associations,
    }),
    (error: unknown) => error instanceof TaskConversationContextError
      && error.code === "TOO_MANY_TURNS",
  );
});

test("zero owned turns makes no upstream request and retains empty conversation links", async () => {
  const associations = associationFixture({
    sessions: [
      { sessionId: "owned-empty", turns: [] },
      { sessionId: "foreign", userId: "other-user", turns: [linkedTurn(randomUUID(), turnId(), 1)] },
    ],
  });
  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async () => associations,
    resolveAssociations: async () => { throw new Error("must not resolve empty links"); },
    resolveLlmBaseUrl: async () => { throw new Error("must not resolve upstream"); },
    fetchImpl: (async () => { throw new Error("must not fetch"); }) as typeof fetch,
  });
  assert.equal(result.continuationSessionId, "owned-empty");
  assert.deepEqual(result.sessions.map((session) => session.sessionId), ["owned-empty"]);
  assert.equal(result.partial, false);
});

test("identity batch failures stay per-turn and never accept malformed or foreign ownership", async () => {
  const triggers = Array.from({ length: 7 }, () => randomUUID());
  const ids = triggers.map(() => turnId());
  const associations = associationFixture({
    sessions: [{ sessionId: randomUUID(), turns: triggers.map((trigger, i) => linkedTurn(trigger, ids[i], i)) }],
  });
  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async () => associations,
    resolveAssociations: async ({ triggerMessageIds = [] }) =>
      uniqueResolutions(associations.task.id, triggerMessageIds),
    resolveLlmBaseUrl: async () => "http://llm-bawt.test",
    fetchImpl: (async (input) => new URL(String(input)).pathname === "/v1/turn-changed-files"
      ? jsonResponse({ by_message: {} })
      : jsonResponse({
          by_turn: {
            [ids[0]]: { id: ids[0], bot_id: "loopy", user_id: "operator", request: "never returned" },
            [ids[1]]: null,
            [ids[2]]: { id: ids[2], bot_id: "foreign", user_id: "operator" },
            [ids[3]]: { id: ids[3], bot_id: "loopy", user_id: "other-user" },
            [ids[4]]: { id: ids[4], bot_id: "loopy", user_id: null },
            [ids[5]]: { id: "wrong-id", bot_id: "loopy", user_id: "operator" },
            // ids[6] deliberately absent: malformed response, not a missing row.
          },
        })) as typeof fetch,
  });
  assert.deepEqual(result.sessions[0].turns.map((turn) => turn.changedFilesStatus), [
    "no_changes", "missing_provenance", "missing_provenance", "missing_provenance",
    "unavailable", "unavailable", "unavailable",
  ]);
  assert.equal(result.failures[0].affectedTurns, 3);
  assert.equal(result.partial, true);
  assert.ok(!JSON.stringify(result).includes("never returned"));
});

for (const mode of ["upstream_error", "timeout", "malformed"] as const) {
  test(`identity batch ${mode} degrades safely without full-debug fallback`, async () => {
    const trigger = randomUUID();
    const id = turnId();
    const associations = associationFixture({
      sessions: [{ sessionId: randomUUID(), turns: [linkedTurn(trigger, id, 0)] }],
    });
    let requests = 0;
    const result = await loadTaskConversationContext("TASK-703", "operator", {
      listAssociations: async () => associations,
      resolveAssociations: async ({ triggerMessageIds = [] }) =>
        uniqueResolutions(associations.task.id, triggerMessageIds),
      resolveLlmBaseUrl: async () => "http://llm-bawt.test",
      fetchImpl: (async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/v1/turn-changed-files") return jsonResponse({ by_message: {} });
        assert.equal(path, "/v1/turn-logs/identities");
        requests++;
        if (mode === "timeout") throw new DOMException("Timed out", "TimeoutError");
        return mode === "upstream_error" ? jsonResponse({}, 503) : jsonResponse({ by_turn: [] });
      }) as typeof fetch,
    });
    assert.equal(requests, 1);
    assert.equal(result.sessions[0].turns[0].changedFilesStatus, "unavailable");
    assert.equal(result.sessions[0].turns[0].turnId, id);
    assert.equal(result.partial, true);
    assert.equal(result.failures[0].affectedTurns, 1);
  });
}

test("mismatched and trigger-only summaries batch only required identities and retain file evidence", async () => {
  const triggers = [randomUUID(), randomUUID(), randomUUID()];
  const linked = turnId();
  const resolved = turnId();
  const triggerOnly = turnId();
  const associations = associationFixture({
    sessions: [{ sessionId: randomUUID(), turns: [
      linkedTurn(triggers[0], linked, 0),
      linkedTurn(triggers[1], null, 1),
      linkedTurn(triggers[2], linked, 2),
    ] }],
  });
  const requested: string[][] = [];
  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async () => associations,
    resolveAssociations: async ({ triggerMessageIds = [] }) =>
      uniqueResolutions(associations.task.id, triggerMessageIds),
    resolveLlmBaseUrl: async () => "http://llm-bawt.test",
    fetchImpl: (async (input, init) => {
      if (new URL(String(input)).pathname === "/v1/turn-changed-files") {
        return jsonResponse({ by_message: {
          [triggers[0]]: summary(resolved, "unverified.ts"),
          [triggers[1]]: summary(triggerOnly, "frozen-evidence.ts"),
        } });
      }
      requested.push(JSON.parse(String(init?.body)).turn_ids);
      return identityResponse(init);
    }) as typeof fetch,
  });
  assert.deepEqual(requested, [[linked, triggerOnly]], "deduplicate repeated linked-turn identities");
  const [mismatch, available, empty] = result.sessions[0].turns;
  assert.equal(mismatch.turnIdMismatch, true);
  assert.equal(mismatch.turnId, linked);
  assert.equal(mismatch.changedFiles, null, "never accept an unverified replacement turn");
  assert.equal(mismatch.changedFilesStatus, "missing_provenance");
  assert.equal(available.turnId, triggerOnly);
  assert.equal(available.changedFiles?.files[0].path, "frozen-evidence.ts");
  assert.equal(available.changedFiles?.files[0].has_content, true);
  assert.equal(empty.changedFilesStatus, "no_changes");
});

test("passes commit state and evidence through, dropping malformed values", async () => {
  const trigger = randomUUID();
  const turn = turnId();
  const associations = associationFixture({
    sessions: [{ sessionId: randomUUID(), turns: [linkedTurn(trigger, turn, 1)] }],
  });
  const base = summary(turn, "frontend/server/index.ts");
  const files = [
    {
      ...base.files[0],
      created_at: "2026-10-27T10:00:00.000Z",
      ignored: false,
      in_repo: true,
      commit_state: "committed",
      commit_evidence: { repo_id: "r1", repo_path: "frontend/server/index.ts", commit_hash: "abc1234", checked_head: "h", extra: 1 },
    },
    { ...base.files[0], path: "b.ts", commit_state: "bogus", commit_evidence: { repo_id: 7 } },
  ];
  const result = await loadTaskConversationContext("TASK-703", "operator", {
    listAssociations: async () => associations,
    resolveAssociations: async ({ triggerMessageIds = [] }) =>
      uniqueResolutions(associations.task.id, triggerMessageIds),
    resolveLlmBaseUrl: async () => "http://llm-bawt.test",
    fetchImpl: (async (input, init) => upstreamFetch(input, {
      [trigger]: { ...base, files, total_files: 2 },
    }, init)) as typeof fetch,
  });
  const [good, bad] = result.sessions[0].turns[0].changedFiles!.files;
  assert.equal(good.commit_state, "committed");
  assert.deepEqual(good.commit_evidence, { repo_id: "r1", repo_path: "frontend/server/index.ts", commit_hash: "abc1234" });
  assert.equal(good.created_at, "2026-10-27T10:00:00.000Z");
  assert.equal(bad.commit_state, undefined);
  assert.equal(bad.commit_evidence, undefined);
});
