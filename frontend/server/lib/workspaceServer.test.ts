import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { publishHealthChanged, publishServicesChanged, publishTaskChanged } from "./taskWrites/publish";
import { inGitWorktree } from "./workspaceServer";

test("TASK-3922: only a linked worktree counts as a workspace; a clone and an image don't", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-server-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const server = (name: string) => {
    const dir = path.join(root, name, "frontend/server/lib");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const [worktree, clone, image] = ["worktree", "clone", "image"].map(server);
  fs.writeFileSync(path.join(root, "worktree/.git"), "gitdir: /elsewhere/.git/worktrees/x\n");
  fs.mkdirSync(path.join(root, "clone/.git"));
  assert.equal(inGitWorktree(worktree), true);
  assert.equal(inGitWorktree(clone), false);
  assert.equal(inGitWorktree(image), false);
});

test("TASK-3922: a workspace server keeps its health and inventory to itself; a deployment publishes them", async (t) => {
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "POST") sent.push(String(url).split("/v1/events/")[1]);
    return new Response("{}", { status: 202 });
  });
  await publishHealthChanged({ status: "ok" }, { status: "ok" }, true);
  await publishServicesChanged({}, true);
  assert.deepEqual(sent, []);
  await publishHealthChanged({ status: "ok" }, { status: "ok" }, false);
  await publishServicesChanged({}, false);
  // A write is real wherever it was made.
  await publishTaskChanged(new Set(["task"]));
  assert.deepEqual(sent, ["health-changed", "services-changed", "task-changed"]);
});
