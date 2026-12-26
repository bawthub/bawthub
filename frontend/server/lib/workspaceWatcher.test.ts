import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { gitExpandDir, gitWatchDirs, watchDirectory, WorkspaceWatcher, type WorkspaceFingerprintEvent } from "./workspaceWatcher";

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

function harness(dirsFor: (tree: string) => string[] = () => ["/t/a", "/t/b"]) {
  let value = "f1";
  let reads = 0;
  const watched = new Map<string, (name: string | null) => void>();
  const closed: string[] = [];
  const watcher = new WorkspaceWatcher({
    listTrees: async () => ["/t", "gone\0missing"],
    fingerprint: async () => { reads += 1; return { fingerprint: value, trees: 1, generatedAt: "x" }; },
    watchDirs: async (tree) => dirsFor(tree),
    watch: (dir, onChange) => { watched.set(dir, onChange); return { close: () => { closed.push(dir); watched.delete(dir); } }; },
    reconcileMs: 60_000,
    debounceMs: 5,
  });
  return { watcher, watched, closed, set: (v: string) => { value = v; }, reads: () => reads };
}

test("TASK-2109: watches only while subscribed and publishes only a moved fingerprint", async () => {
  const h = harness();
  const seen: WorkspaceFingerprintEvent[] = [];
  const off = h.watcher.subscribe((e) => seen.push(e));
  await tick();
  assert.deepEqual([...h.watched.keys()], ["/t/a", "/t/b"], "missing trees are skipped");
  assert.deepEqual(seen.map((e) => e.fingerprint), ["f1"], "first pass publishes the baseline");

  h.watched.get("/t/a")!(null);
  h.watched.get("/t/b")!(null);
  await tick();
  assert.equal(seen.length, 1, "an unchanged fingerprint publishes nothing");
  assert.equal(h.reads(), 2, "a burst of changes is one recompute");

  h.set("f2");
  h.watched.get("/t/a")!(null);
  await tick();
  assert.deepEqual(seen.map((e) => e.fingerprint), ["f1", "f2"]);
  assert.equal(h.watcher.current()?.fingerprint, "f2");

  off();
  assert.deepEqual(h.closed.sort(), ["/t/a", "/t/b"], "last unsubscribe closes every watch");
  assert.equal(h.watcher.current(), null, "a later subscriber starts fresh");
});

test("TASK-2109: the watch set is capped", async () => {
  const dirs = Array.from({ length: 10 }, (_, i) => `/t/${i}`);
  let value = 0;
  const watcher = new WorkspaceWatcher({
    listTrees: async () => ["/t"], fingerprint: async () => ({ fingerprint: String(++value), trees: 1, generatedAt: "x" }),
    watchDirs: async () => dirs, watch: () => ({ close() {} }), maxDirs: 4, reconcileMs: 60_000, log: () => {},
  });
  const off = watcher.subscribe(() => {});
  await tick();
  assert.equal(watcher.watchedDirs, 4);
  off();
});

test("TASK-2109: gitWatchDirs covers Git metadata and every non-ignored directory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ws-watch-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString();
    git("init", "-q");
    fs.mkdirSync(path.join(root, "src", "deep"), { recursive: true });
    fs.mkdirSync(path.join(root, "node_modules", "x"), { recursive: true });
    fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\n");
    fs.writeFileSync(path.join(root, "src", "deep", "a.ts"), "1");
    fs.writeFileSync(path.join(root, "node_modules", "x", "i.js"), "1");
    return gitWatchDirs(root, async (cwd, args) => {
      try { return { stdout: execFileSync("git", args, { cwd, stdio: "pipe" }).toString(), code: 0 }; }
      catch { return { stdout: "", code: 1 }; }
    }).then((dirs) => {
      const real = fs.realpathSync(root);
      const rel = dirs.map((d) => path.relative(root, d) || path.relative(real, d) || ".");
      assert.ok(rel.includes("src") && rel.includes(path.join("src", "deep")), "ancestors included");
      assert.ok(rel.includes(".git") && rel.includes(path.join(".git", "refs", "heads")), "git metadata");
      assert.ok(!rel.some((d) => d.startsWith("node_modules")), "ignored dirs are never watched");
    }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
});

const realGit = async (cwd: string, args: string[]) => {
  try { return { stdout: execFileSync("git", args, { cwd, stdio: "pipe" }).toString(), code: 0 }; }
  catch (error) { return { stdout: String((error as { stdout?: Buffer }).stdout ?? ""), code: (error as { status?: number }).status ?? 1 }; }
};

/** Content fingerprint of every non-.git file: moves on any write Git would see. */
function contentFingerprint(root: string): WorkspaceFingerprintEvent {
  const parts: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else parts.push(`${path.relative(root, abs)}=${fs.readFileSync(abs, "utf8")}`);
    }
  };
  walk(root);
  return { fingerprint: parts.sort().join("|"), trees: 1, generatedAt: "x" };
}

async function until(check: () => boolean, ms = 3_000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await tick(25);
  return check();
}

test("TASK-2109 r2: new directories are armed from inotify, not at the reconcile", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ws-new-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\n");
  const watcher = new WorkspaceWatcher({
    listTrees: async () => [root],
    fingerprint: async () => contentFingerprint(root),
    watchDirs: (tree) => gitWatchDirs(tree, realGit),
    expand: (tree, entry) => gitExpandDir(tree, entry, realGit),
    watch: watchDirectory,
    reconcileMs: 600_000,
    debounceMs: 20,
  });
  const seen: string[] = [];
  const off = watcher.subscribe((e) => seen.push(e.fingerprint));
  try {
    assert.ok(await until(() => seen.length === 1), "baseline");
    const has = (text: string) => () => seen.some((f) => f.includes(text));

    // Created with a file, then edited before any reconcile.
    fs.mkdirSync(path.join(root, "new"));
    fs.writeFileSync(path.join(root, "new", "a.ts"), "created");
    assert.ok(await until(has("new/a.ts=created")), "creation published");
    await tick(100);
    fs.writeFileSync(path.join(root, "new", "a.ts"), "edited");
    assert.ok(await until(has("new/a.ts=edited")), "edit inside the new directory published");

    // Created empty, first file later, nested.
    fs.mkdirSync(path.join(root, "empty", "deep"), { recursive: true });
    await tick(200);
    fs.writeFileSync(path.join(root, "empty", "deep", "b.ts"), "first");
    assert.ok(await until(has("empty/deep/b.ts=first")), "first file in a once-empty directory published");

    // Deleted and made again (a branch switch): the new directory is watched.
    fs.rmSync(path.join(root, "new"), { recursive: true });
    fs.mkdirSync(path.join(root, "new"));
    fs.writeFileSync(path.join(root, "new", "a.ts"), "again");
    assert.ok(await until(has("new/a.ts=again")), "recreation published");
    await tick(200);
    fs.writeFileSync(path.join(root, "new", "a.ts"), "edited again");
    assert.ok(await until(has("new/a.ts=edited again")), "edit inside the recreated directory published");

    // Ignored directories are never armed.
    fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
    await tick(200);
    const before = watcher.watchedDirs;
    fs.mkdirSync(path.join(root, "node_modules", "pkg", "x"));
    await tick(200);
    assert.equal(watcher.watchedDirs, before);
  } finally {
    off();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("F126: with nobody looking changes gather into one slow pass, and waking reads them at once", async () => {
  let idle = true;
  const passes: Array<string[] | null> = [];
  const watched = new Map<string, (name: string | null) => void>();
  const make = (reconcileMs: number, idleReconcileMs: number) => new WorkspaceWatcher({
    listTrees: async () => ["/a", "/b"], watchDirs: async (tree) => [tree],
    fingerprint: async (changed) => { passes.push(changed && [...changed].sort()); return { fingerprint: String(passes.length), trees: 2, generatedAt: "x" }; },
    watch: (dir, onChange) => { watched.set(dir, onChange); return { close() {} }; },
    reconcileMs, debounceMs: 5, idle: () => idle, idleWaitMs: 150, idleReconcileMs,
  });
  let watcher = make(60_000, 60_000);
  let off = watcher.subscribe(() => {});
  await tick();
  assert.deepEqual(passes, [null]);
  watched.get("/a")!(null);
  await tick(60);
  watched.get("/b")!(null);
  await tick(60);
  assert.deepEqual(passes, [null], "still gathering");
  await tick(80);
  assert.deepEqual(passes, [null, ["/a", "/b"]], "both in one pass, which later changes don't put off");

  watched.get("/a")!(null);
  assert.equal(watcher.behind, true);
  idle = false;
  await watcher.wake();
  assert.deepEqual(passes.slice(2), [["/a"]]);
  assert.equal(watcher.behind, false);
  await watcher.wake();
  watched.get("/b")!(null);
  await tick(40);
  assert.deepEqual(passes.slice(2), [["/a"], ["/b"]], "nothing to catch up on, then live again");
  off();

  // The regular full read also slows down, and waking makes up for it.
  idle = true;
  passes.length = 0;
  watcher = make(20, 60_000);
  off = watcher.subscribe(() => {});
  await tick(100);
  assert.deepEqual(passes, [null]);
  idle = false;
  await watcher.wake();
  assert.deepEqual(passes.slice(0, 2), [null, null]);
  off();
});

test("waking ends once what gathered is read, though files keep changing", async () => {
  let change: (name: string | null) => void = () => {};
  let busy = true;
  let passes = 0;
  const watcher = new WorkspaceWatcher({
    listTrees: async () => ["/a"], watchDirs: async (tree) => [tree],
    fingerprint: async () => {
      passes++;
      // Saved again during every pass, so one more always follows.
      if (busy) change(null);
      await tick(15);
      return { fingerprint: String(passes), trees: 1, generatedAt: "x" };
    },
    watch: (_dir, onChange) => { change = onChange; return { close() {} }; },
    reconcileMs: 60_000, debounceMs: 1,
  });
  const off = watcher.subscribe(() => {});
  try {
    await tick(20);
    change(null);
    const woke = await Promise.race([watcher.wake().then(() => true), tick(500).then(() => false)]);
    assert.equal(woke, true);
    assert.ok(passes <= 4, `${passes} passes`);
  } finally { busy = false; off(); }
});
