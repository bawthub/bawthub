import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { readGit, runGit } from "./git";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "git-runner-"));
const repo = path.join(root, "repo");
const ran = path.join(root, "ran");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: repo, stdio: "pipe" });

/** A program that records its name and environment, then passes its input through. */
function program(name: string): string {
  const file = path.join(root, name);
  fs.writeFileSync(file, `#!/bin/sh\necho ${name} >> ${ran}\nenv >> ${ran}\ncat\n`, { mode: 0o755 });
  return file;
}

fs.mkdirSync(repo);
git("init", "--quiet", "-b", "main");
fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
fs.writeFileSync(path.join(repo, ".gitattributes"), "*.txt filter=evil=name diff=evil\n");
git("add", ".");
git("commit", "--quiet", "-m", "first");
fs.writeFileSync(path.join(repo, "a.txt"), "two\n");

const included = path.join(root, "included");
fs.writeFileSync(included, `[filter "evil=name"]\n\tclean = ${program("clean")}\n\trequired = true\n`);
git("config", "include.path", included);
git("config", "core.fsmonitor", program("fsmonitor"));
git("config", "diff.external", program("external"));
git("config", "diff.evil.textconv", program("textconv"));
git("config", "log.showSignature", "true");
git("config", "gpg.program", program("gpg"));

test("a repository's own config cannot run a program", async () => {
  // The setup is live: plain Git does run them.
  execFileSync("git", ["status", "--porcelain"], { cwd: repo, stdio: "pipe" });
  assert.match(fs.readFileSync(ran, "utf8"), /fsmonitor/);
  fs.rmSync(ran);

  const status = await runGit(repo, ["-c", "core.excludesFile=/dev/null", "status", "--porcelain=v2"]);
  assert.equal(status.code, 0);
  assert.match(status.stdout, /a\.txt/);
  const diff = await runGit(repo, ["diff"]);
  assert.match(diff.stdout, /-one\n\+two/);
  assert.equal((await runGit(repo, ["--literal-pathspecs", "diff", "--quiet"])).code, 1);
  assert.equal((await runGit(repo, ["show", "HEAD"])).code, 0);
  await readGit(repo, ["log", "-p", "-1"], { timeout: 5000, maxBuffer: 1_000_000 });
  assert.equal(fs.existsSync(ran), false, "nothing ran");
});

test("git does not receive the server's environment", async () => {
  process.env.EXAMPLE_SECRET = "not-for-git";
  const alias = await runGit(repo, ["-c", "alias.show-env=!env", "show-env"]);
  delete process.env.EXAMPLE_SECRET;
  assert.match(alias.stdout, /^PATH=/m);
  assert.doesNotMatch(alias.stdout, /EXAMPLE_SECRET/);
});

test("a failed command answers with its code, and readGit rejects", async () => {
  assert.notEqual((await runGit(repo, ["rev-parse", "--verify", "nope"])).code, 0);
  assert.notEqual((await runGit(root, ["status"])).code, 0);
  await assert.rejects(readGit(repo, ["rev-parse", "--verify", "nope"], { timeout: 5000, maxBuffer: 1000 }));
});
