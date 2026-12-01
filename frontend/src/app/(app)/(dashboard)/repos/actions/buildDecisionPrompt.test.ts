import assert from "node:assert/strict";
import test from "node:test";
import { buildDecisionPrompt, buildDecisionRequest, renderDecisionRequest, type DecisionAction, type DecisionPromptInput } from "./buildDecisionPrompt";

const input: DecisionPromptInput = {
  action: "find-owner", fingerprint: "fp-investigation",
  group: { id: "unattributed", kind: "unattributed", title: "Unattributed changes", fileKeys: [], repoIds: ["repo-1"] },
  files: [{ repoId: "repo-1", repoKey: "fixture", repoName: "fixture", repoPath: "/fixture", path: "src/catalog.ts", staged: false, status: "M", submodule: false, added: 2, deleted: 1 }],
  attributionByKey: {},
};

for (const action of ["find-owner", "review", "commit-bot", "commit-turn", "commit-task", "commit-safe", "commit-aggregate"] satisfies DecisionAction[]) {
  test(`${action} uses its DB template with data, never a body override`, async () => {
    const data = buildDecisionRequest({ ...input, action });
    let calls = 0;
    const request: typeof fetch = async (url, init) => {
      calls++;
      assert.equal(url, `/api/chat/proxy/v1/prompts/repos.workspace.${action.replaceAll("-", "_")}/preview?scope_type=global`);
      assert.equal(init?.cache, "no-store");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.body, undefined);
      assert.deepEqual(body.required_vars, ["heading", "fingerprint", "bot_id", "scope"]);
      assert.equal(body.variables.fingerprint, input.fingerprint);
      assert.match(body.variables.scope, /src\/catalog.ts/);
      return Response.json({ valid: true, rendered_preview: `DB policy for ${action}` });
    };
    assert.equal(await renderDecisionRequest(data, request), `DB policy for ${action}`);
    assert.equal(calls, 1);
    assert.equal("prompt" in data, false);
  });
}

test("non-commit delivery appends evidence exactly once to the registry result", async () => {
  const request: typeof fetch = async () => Response.json({ valid: true, rendered_preview: "Live investigation policy" });
  assert.equal(await buildDecisionPrompt(input, request), `Live investigation policy\n\n${buildDecisionRequest(input).evidence}`);
});

test("registry edits are read again for the next request", async () => {
  let version = 0;
  const request: typeof fetch = async () => Response.json({ valid: true, rendered_preview: `Policy ${++version}` });
  const data = buildDecisionRequest(input);
  assert.equal(await renderDecisionRequest(data, request), "Policy 1");
  assert.equal(await renderDecisionRequest(data, request), "Policy 2");
});

for (const [name, response] of [
  ["missing template", () => Response.json({ detail: "Not found" }, { status: 404 })],
  ["invalid template", () => Response.json({ valid: false, rendered_preview: "unsafe", errors: ["Missing required placeholders"] })],
  ["blank template", () => Response.json({ valid: true, rendered_preview: " " })],
  ["non-string template", () => Response.json({ valid: true, rendered_preview: {} })],
  ["invalid JSON", () => new Response("unavailable", { status: 503 })],
  ["missing validity", () => Response.json({ rendered_preview: "not validated" })],
] as const) {
  test(`${name} fails closed without code-default instructions`, async () => {
    await assert.rejects(buildDecisionPrompt(input, async () => response()), /Could not load repos.workspace.find_owner/);
  });
}

test("network errors propagate without a fallback", async () => {
  await assert.rejects(buildDecisionPrompt(input, async () => { throw new Error("offline"); }), /offline/);
});

test("zero-match historical candidates retain counts and identity for registry guidance", () => {
  const file = input.files[0];
  const request = buildDecisionRequest({ ...input, attributionByKey: {
    [`${file.repoId}\u00000\u0000${file.path}`]: {
      repoId: file.repoId, repoKey: file.repoKey, path: file.path, staged: false, ownership: "unattributed", unmatchedChanges: 3,
      candidates: [{ turnId: "old-turn", triggerMessageId: "old-message", botId: "old-bot", sessionId: null, createdAt: "2026-08-04T00:00:00Z", confidence: "probable", matchedChanges: 0, dirtyChanges: 3, candidateChanges: 1, dirtyCoverage: 0, candidateCoverage: 0, dirtyHunks: [], exactTransition: false, finalSnapshot: false, prompt: null, truncated: false, taskAssociation: { status: "unique", task: { id: "old-task", shortId: "TASK-old" } } }],
    },
  } });
  const evidence = JSON.parse(request.evidence.slice("Structured scope:\n".length));
  assert.equal(evidence[0].candidates[0].matched_changes, 0);
  assert.equal(evidence[0].candidates[0].dirty_changes, 3);
  assert.equal(evidence[0].candidates[0].bot_id, "old-bot");
  assert.deepEqual(evidence[0].candidates[0].dirty_hunks, []);
});
