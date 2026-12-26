import assert from "node:assert/strict";
import test from "node:test";
import { buildDecisionRequest } from "../actions/buildDecisionPrompt";
import { botFileOwnership, botGroupAction } from "./botOwnership";
import { buildWorkspaceModel, projectWorkspace } from "./buildWorkspaceModel";
import { parseWorkspaceQuery, serializeWorkspaceQuery } from "./queryState";
import {
  repoFileIdentityKey,
  type WorkspaceCandidate,
  type WorkspaceFile,
  type WorkspaceFileAttribution,
  type WorkspaceProvenanceResponse,
  type WorkspaceStatusResponse,
} from "@/lib/repoWorkspace";

function file(repoId: string, path: string): WorkspaceFile {
  const name = repoId === "repo-a" ? "bawthub" : "llm-bawt";
  return { repoId, repoKey: name, repoName: name, repoPath: name, path, status: "M", staged: false, submodule: false, added: 1, deleted: 0 };
}

function candidate(
  turnId: string,
  botId: string | null,
  confidence: WorkspaceCandidate["confidence"],
  createdAt: string,
  task: { id: string; shortId: string } | null = null,
): WorkspaceCandidate {
  return {
    turnId, triggerMessageId: null, botId, sessionId: null, createdAt, confidence,
    matchedChanges: 1, dirtyChanges: 2, candidateChanges: 1, dirtyCoverage: 0.5, candidateCoverage: 1,
    dirtyHunks: [1], exactTransition: false, finalSnapshot: false, prompt: `prompt ${turnId}`, truncated: false,
    taskAssociation: task ? { status: "unique", task } : { status: "unassociated" },
  };
}

function attribution(
  target: WorkspaceFile,
  ownership: WorkspaceFileAttribution["ownership"],
  unmatchedChanges: number,
  candidates: WorkspaceCandidate[],
): WorkspaceFileAttribution {
  return { repoId: target.repoId, repoKey: target.repoKey, path: target.path, staged: false, ownership, unmatchedChanges, candidates };
}

const task1 = { id: "task-1", shortId: "TASK-1" };
const task2 = { id: "task-2", shortId: "TASK-2" };
// Two caid turns each matched part of the file; together they explain all of it.
const multiTurn = file("repo-a", "multi.ts");
// caid and snark both have proven changes in the same file.
const crossBot = file("repo-a", "cross.ts");
const snarkSolo = file("repo-b", "solo.ts");
const manual = file("repo-a", "manual.ts");
// Only a path/tool record from al — no matching bytes.
const probableOnly = file("repo-a", "probable.ts");
const noBot = file("repo-b", "nobot.ts");
const files = [multiTurn, crossBot, snarkSolo, manual, probableOnly, noBot];

const status: WorkspaceStatusResponse = {
  fingerprint: "fp-bot",
  generatedAt: "2026-09-28T00:00:00Z",
  totalFiles: files.length,
  truncated: false,
  warnings: [],
  repos: [
    { repo: { id: "repo-a", name: "bawthub", path: "bawthub" }, branch: "main", upstream: null, ahead: 0, behind: 0, files: files.filter((item) => item.repoId === "repo-a") },
    { repo: { id: "repo-b", name: "llm-bawt", path: "llm-bawt" }, branch: "master", upstream: null, ahead: 0, behind: 0, files: files.filter((item) => item.repoId === "repo-b") },
  ],
};

const attributions = [
  attribution(multiTurn, "shared", 0, [
    candidate("caid-2", "caid", "partial", "2026-09-28T02:00:00Z", task2),
    candidate("caid-1", "caid", "partial", "2026-09-28T01:00:00Z", task1),
  ]),
  attribution(crossBot, "shared", 0, [
    candidate("snark-1", "snark", "partial", "2026-09-28T03:00:00Z"),
    candidate("caid-1", "caid", "partial", "2026-09-28T01:00:00Z", task1),
  ]),
  attribution(snarkSolo, "owned", 0, [candidate("snark-1", "snark", "exact", "2026-09-28T03:00:00Z")]),
  attribution(manual, "unattributed", 3, []),
  attribution(probableOnly, "unattributed", 2, [candidate("al-1", "al", "probable", "2026-09-28T04:00:00Z")]),
  attribution(noBot, "owned", 0, [candidate("ghost-1", null, "exact", "2026-09-28T00:30:00Z")]),
];

const provenance: WorkspaceProvenanceResponse = {
  generatedAt: "2026-09-28T00:00:01Z",
  statusFingerprint: "fp-bot",
  warnings: [],
  truncated: false,
  tasks: {
    "task-1": { id: "task-1", shortId: "TASK-1", title: "One", status: "IN_PROGRESS", agentBotId: "caid", project: null },
    "task-2": { id: "task-2", shortId: "TASK-2", title: "Two", status: "IN_PROGRESS", agentBotId: "caid", project: null },
  },
  turns: [],
  files: attributions,
};

const key = (target: WorkspaceFile) => repoFileIdentityKey(target);
const evidenceFor = (target: WorkspaceFile) => attributions.find((item) => item.path === target.path);

test("bot lens groups files per bot, alphabetically, then shared/unknown/unattributed", () => {
  const model = buildWorkspaceModel(status, provenance);
  assert.deepEqual(model.botGroups.map((group) => group.id), [
    "bot:al", "bot:caid", "bot:snark", "bot-shared", "bot-unknown", "bot-unattributed",
  ]);
  const byId = Object.fromEntries(model.botGroups.map((group) => [group.id, group]));
  assert.deepEqual(new Set(byId["bot:caid"].fileKeys), new Set([key(multiTurn), key(crossBot)]));
  assert.deepEqual(new Set(byId["bot:snark"].fileKeys), new Set([key(crossBot), key(snarkSolo)]));
  assert.deepEqual(byId["bot-shared"].fileKeys, [key(crossBot)]);
  assert.deepEqual(byId["bot-unknown"].fileKeys, [key(noBot)]);
  assert.deepEqual(new Set(byId["bot-unattributed"].fileKeys), new Set([key(manual), key(probableOnly)]));
  assert.equal(byId["bot:caid"].subtitle, "2 turns · TASK-1, TASK-2");
  assert.equal(byId["bot:caid"].createdAt, "2026-09-28T02:00:00Z");
  // Bot groups span tasks; they must not claim one for deliveries.
  assert.equal(byId["bot:caid"].taskIds, undefined);
});

test("bot lens never drops dirty scope", () => {
  const model = buildWorkspaceModel(status, provenance);
  const projection = projectWorkspace(model, "bot", {});
  assert.deepEqual(new Set(projection.visibleFileKeys), new Set(files.map(key)));
});

test("bot filter narrows to one bot and unknown bots fall back to all", () => {
  const model = buildWorkspaceModel(status, provenance);
  assert.deepEqual(projectWorkspace(model, "bot", { botId: "snark" }).groups.map((group) => group.id), ["bot:snark"]);
  assert.equal(projectWorkspace(model, "bot", { botId: "nobody" }).groups.length, model.botGroups.length);
});

test("pending or stale provenance produces no bot groups", () => {
  for (const pending of [undefined, { ...provenance, statusFingerprint: "old" }]) {
    assert.equal(buildWorkspaceModel(status, pending).botGroups.length, 0);
  }
});

test("several turns from one bot that explain a file make it that bot's", () => {
  assert.equal(evidenceFor(multiTurn)?.ownership, "shared");
  assert.equal(botFileOwnership(evidenceFor(multiTurn), "caid"), "owned");
  assert.equal(botFileOwnership(evidenceFor(crossBot), "caid"), "shared");
  assert.equal(botFileOwnership(evidenceFor(crossBot), "snark"), "shared");
  assert.equal(botFileOwnership(evidenceFor(snarkSolo), "snark"), "owned");
  assert.equal(botFileOwnership(evidenceFor(snarkSolo), "caid"), "unattributed");
  // Probable evidence is never enough for a safe action.
  assert.equal(botFileOwnership(evidenceFor(probableOnly), "al"), "unattributed");
});

test("unmatched changes keep a single-bot file shared", () => {
  const partial = attribution(multiTurn, "shared", 1, evidenceFor(multiTurn)?.candidates ?? []);
  assert.equal(botFileOwnership(partial, "caid"), "shared");
});

test("globally owned stays owned when a newer probable turn from another bot is selected", () => {
  const evidence = attribution(snarkSolo, "owned", 0, [
    candidate("al-9", "al", "probable", "2026-09-28T09:00:00Z"),
    candidate("snark-1", "snark", "exact", "2026-09-28T03:00:00Z"),
  ]);
  assert.equal(botFileOwnership(evidence, "snark"), "owned");
});

test("bot group action commits all, the owned subset, or asks for review", () => {
  const byKey = Object.fromEntries(attributions.map((item) => [repoFileIdentityKey(item), item]));
  assert.equal(botGroupAction([key(multiTurn)], byKey, "caid"), "commit-bot");
  assert.equal(botGroupAction([key(multiTurn), key(crossBot)], byKey, "caid"), "commit-safe");
  assert.equal(botGroupAction([key(probableOnly)], byKey, "al"), "review");
});

test("bot decision prompt scopes ownership to the bot and names candidate bots", () => {
  const model = buildWorkspaceModel(status, provenance);
  const group = model.botGroups.find((item) => item.id === "bot:caid")!;
  const prompt = buildDecisionRequest({
    action: "commit-safe",
    group,
    fingerprint: "fp-bot",
    files: group.fileKeys.map((fileKey) => model.filesByKey[fileKey]),
    attributionByKey: model.attributionByKey,
  });
  assert.equal(prompt.variables.bot_id, "caid");
  assert.equal(prompt.templateKey, "repos.workspace.commit_safe");
  assert.match(prompt.evidence, /"bot_ownership": "owned"/);
  assert.match(prompt.evidence, /"bot_ownership": "shared"/);
  assert.match(prompt.evidence, /"bot_id": "snark"/);
  const turnPrompt = buildDecisionRequest({
    action: "commit-safe",
    group: { id: "turn:x", kind: "turn", title: "x", fileKeys: [], repoIds: [] },
    fingerprint: "fp-bot",
    files: [multiTurn],
    attributionByKey: model.attributionByKey,
  });
  assert.equal(turnPrompt.variables.bot_id, "none");
  assert.doesNotMatch(turnPrompt.evidence, /bot_ownership/);
});

test("bot view and bot filter round-trip through the URL", () => {
  const query = parseWorkspaceQuery(new URLSearchParams("view=bot&bot=caid"));
  assert.equal(query.lens, "bot");
  assert.equal(query.bot, "caid");
  assert.match(serializeWorkspaceQuery(query), /view=bot&bot=caid/);
});
