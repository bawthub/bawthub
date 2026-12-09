import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { githubHookRoutes } from "./github-hooks";
import type { TaskDispatchDeliveryRequest, TaskDispatchSubmission } from "../lib/taskDispatchDelivery";

const SECRET = "test-secret";
const ENV = { BAWTHUB_GITHUB_HOOK_USER: "sample-user", BAWTHUB_GITHUB_HOOK_BOT: "coord" } as NodeJS.ProcessEnv;

function job(overrides: Record<string, unknown> = {}) {
  return {
    action: "completed",
    repository: { full_name: "example/app", default_branch: "main" },
    workflow_job: {
      id: 7, name: "offline", workflow_name: "tests", conclusion: "failure", head_branch: "main",
      head_sha: "0123456789abcdef", run_id: 42, run_attempt: 1, html_url: "https://github.com/example/app/actions/runs/42/job/7",
      steps: [{ name: "Checkout", conclusion: "success" }, { name: "Run make test-all", conclusion: "failure" }],
      ...overrides,
    },
  };
}

function setup(result: TaskDispatchSubmission = { kind: "queued", receipt: { deliveryId: "d1" } as never }, env = ENV) {
  const sent: TaskDispatchDeliveryRequest[] = [];
  const app = githubHookRoutes({
    secret: () => SECRET,
    env,
    submit: async (req) => { sent.push(req); return result; },
  });
  const post = (payload: unknown, { event = "workflow_job", sign = true, query = "" } = {}) => {
    const body = JSON.stringify(payload);
    const sig = sign ? `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}` : `sha256=${"0".repeat(64)}`;
    return app.request(`/api/hooks/github${query}`, { method: "POST", body, headers: { "x-github-event": event, "x-hub-signature-256": sig } });
  };
  return { sent, post };
}

test("a failed default-branch job wakes a coordinator naming repo, workflow, commit and run", async () => {
  const { sent, post } = setup();
  const res = await post(job());
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].botId, "coord");
  assert.equal(sent[0].systemNotice, true, "shown as System, never as the hook user (TASK-2927)");
  assert.equal(sent[0].userId, "sample-user");
  const msg = sent[0].message;
  for (const part of ["example/app", "tests", "012345678", "actions/runs/42", "gh run view 42 -R example/app --log-failed"]) {
    assert.ok(msg.includes(part), `missing ${part}`);
  }
});

test("routing comes from server config, never the URL", async () => {
  const { sent, post } = setup();
  await post(job(), { query: "?user=intruder&capability=other" });
  assert.equal(sent[0].userId, "sample-user");
  for (const env of [{}, { BAWTHUB_GITHUB_HOOK_USER: "sample-user" }, { BAWTHUB_GITHUB_HOOK_BOT: "coord" }]) {
    const unconfigured = setup(undefined, env as NodeJS.ProcessEnv);
    assert.equal((await unconfigured.post(job(), { query: "?user=sample-user&bot=coord" })).status, 503);
  }
});

test("every failed job of one run sends the same bytes and trigger (one notice); a rerun attempt gets its own", async () => {
  const { sent, post } = setup();
  await post(job());
  await post(job());
  await post(job({ id: 8, name: "other", html_url: "https://github.com/example/app/actions/runs/42/job/8",
    steps: [{ name: "Checkout", conclusion: "failure" }] }));
  await post(job({ run_attempt: 2 }));
  await post(job({ run_id: 43 }));
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent[0], sent[2], "a second failed job of the same run is the same delivery");
  assert.notEqual(sent[0].triggerMessageId, sent[3].triggerMessageId);
  assert.notEqual(sent[0].triggerMessageId, sent[4].triggerMessageId);
});

test("only an accepted delivery answers 200", async () => {
  for (const result of [
    { kind: "rejected", reason: "denied" },
    { kind: "uncertain", reason: "409" },
    { kind: "not_durable" },
  ] as TaskDispatchSubmission[]) {
    const { post } = setup(result);
    assert.equal((await post(job())).status, 502, result.kind);
  }
});

test("bad signature is refused; passing jobs, other branches and other events are ignored", async () => {
  const { sent, post } = setup();
  assert.equal((await post(job(), { sign: false })).status, 401);
  assert.equal((await post(job({ conclusion: "success" }))).status, 200);
  assert.equal((await post(job({ conclusion: "cancelled" }))).status, 200);
  assert.equal((await post(job({ head_branch: "feature" }))).status, 200);
  assert.equal((await post({ zen: "hi" }, { event: "ping" })).status, 200);
  assert.equal(sent.length, 0);
});

test("the signature covers the raw bytes, so a byte-level change is refused", async () => {
  const { sent } = setup();
  const app = githubHookRoutes({ secret: () => SECRET, env: ENV, submit: async () => { throw new Error("unreachable"); } });
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(job()))]);
  const sigOverStripped = `sha256=${createHmac("sha256", SECRET).update(bytes.subarray(3)).digest("hex")}`;
  const res = await app.request("/api/hooks/github", { method: "POST", body: bytes, headers: { "x-github-event": "workflow_job", "x-hub-signature-256": sigOverStripped } });
  assert.equal(res.status, 401);
  assert.equal(sent.length, 0);
});

test("no secret configured disables the hook", async () => {
  const app = githubHookRoutes({ secret: () => null, env: ENV });
  const res = await app.request("/api/hooks/github", { method: "POST", body: "{}" });
  assert.equal(res.status, 503);
});
