import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalWorkspaceId, resolveWorkspaceIdentity, validRepoRelativePath, workspaceCaptureRoots,
  type WorkspaceRecord, type WorkspaceRepo,
} from "./managedWorkspaceIdentity";

const repos: WorkspaceRepo[] = [{ id: "repo-1", name: "Example", path: "service" }];
const isolated: WorkspaceRecord = {
  id: "wt-1", repoId: "repo-1", ownerBotId: "bot-1",
  path: ".workspaces/wt-1", branch: "task/checkpoint", baseSha: null,
  headSha: null, activeTaskId: null, state: "UNAVAILABLE",
};
const roots = ["/mount/bridge", "/mount/host"];

test("capture roots have a portable default and retain configured mount aliases", () => {
  assert.deepEqual(workspaceCaptureRoots({}), ["/repos", "/home/bridge/dev", "~/dev"]);
  assert.deepEqual(workspaceCaptureRoots({
    REPOS_ROOT: " /mount/repos/ ", REPOS_HOST_ROOT: "/mount/host/",
    CHANGED_FILES_CAPTURE_ROOTS: " /mount/bridge/:~/dev:/mount/repos//: :/",
  }), ["/mount/repos", "/mount/host", "/home/bridge/dev", "~/dev", "/mount/bridge", "/"]);
  assert.deepEqual(workspaceCaptureRoots({ REPOS_ROOT: " ", CHANGED_FILES_CAPTURE_ROOTS: "/capture" }),
    ["/repos", "/home/bridge/dev", "~/dev", "/capture"]);
});

test("a bot's edit in its own workspace resolves with no deployment settings", () => {
  assert.equal(resolveWorkspaceIdentity("/home/bridge/dev/service/src/app.py",
    repos, [], workspaceCaptureRoots({}))?.relativePath, "src/app.py");
});

test("a repository in a bot's own folder resolves by its whole path only", () => {
  const own = [{ id: "repo-2", name: "app", path: "/workspace/bot-1/sam/app" }, ...repos];
  const resolve = (raw: string) => resolveWorkspaceIdentity(raw, own, [], workspaceCaptureRoots({}));
  assert.equal(resolve("/workspace/bot-1/sam/app/src/a.py")?.repoId, "repo-2");
  assert.equal(resolve("/workspace/bot-2/sam/app/src/a.py"), null);
  assert.equal(resolve("/repos/app/src/a.py"), null);
});

test("canonical identity is virtual and independent of any isolated reservation", () => {
  for (const root of roots) {
    assert.deepEqual(resolveWorkspaceIdentity(`${root}/service/src/app.py`, repos, [isolated], roots), {
      repoId: "repo-1", workspaceId: canonicalWorkspaceId("repo-1"), kind: "canonical",
      relativePath: "src/app.py", state: "READY", ownerBotId: null,
    });
  }
  assert.equal(resolveWorkspaceIdentity("/mount/bridge/.workspaces/wt-1/src/app.py",
    repos, [isolated], roots, "bot-1"), null);
});

test("ready workspaces remain nested under the same repository across aliases", () => {
  const ready = { ...isolated, state: "READY" };
  for (const root of roots) {
    assert.deepEqual(resolveWorkspaceIdentity(`${root}/.workspaces/wt-1/src/app.py`,
      repos, [ready], roots, "bot-1"), {
      repoId: "repo-1", workspaceId: "wt-1", kind: "isolated",
      relativePath: "src/app.py", state: "READY", ownerBotId: "bot-1",
    });
  }
  assert.equal(resolveWorkspaceIdentity("/mount/host/.workspaces/wt-1/src/app.py",
    repos, [ready], roots, "bot-2"), null);
});

test("nested unavailable and foreign workspaces cannot fall through to canonical", () => {
  const nested = { ...isolated, path: "service/.workspaces/wt-1", state: "PARKED" };
  assert.equal(resolveWorkspaceIdentity("/mount/bridge/service/.workspaces/wt-1/src/app.py",
    repos, [nested], roots, "bot-1"), null);
  assert.equal(resolveWorkspaceIdentity("/mount/host/service/.workspaces/wt-1/src/app.py",
    repos, [{ ...nested, state: "READY" }], roots, "bot-2"), null);
  assert.deepEqual(resolveWorkspaceIdentity("/mount/bridge/service/src/app.py",
    repos, [nested], roots, "bot-1")?.kind, "canonical");
});

test("roots are exact; traversal, Git metadata, ambiguities and basename guessing fail", () => {
  const ready = { ...isolated, state: "READY" };
  for (const input of [
    "/other/service/src/app.py", "/mount/bridge/service-old/src/app.py",
    "/mount/bridge/service/../.workspaces/wt-1/src/app.py",
    "/mount/bridge/service/.git/config", "/mount/bridge/service/src//app.py",
    "/mount/bridge/service/src/./app.py", "/mount/bridge/service/src/app.py\0suffix",
  ]) {
    assert.equal(resolveWorkspaceIdentity(input, repos, [ready], roots, "bot-1"), null, input);
  }
  const duplicates: WorkspaceRepo[] = [...repos, { id: "repo-2", name: "Duplicate", path: "service" }];
  assert.equal(resolveWorkspaceIdentity("/mount/bridge/service/src/app.py", duplicates, [], roots), null);
  assert.equal(validRepoRelativePath("../outside"), false);
  assert.equal(validRepoRelativePath("src/app.py"), true);
});
