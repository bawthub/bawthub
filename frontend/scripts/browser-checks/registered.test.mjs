import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const git = (...args) => spawnSync("git", args, { cwd: new URL("../../..", import.meta.url), encoding: "utf8" })
  .stdout.split("\n").filter(Boolean);

const run = readFileSync(new URL("./run.mjs", import.meta.url), "utf8");

test("every check in run.mjs still has its file", () => {
  const modules = [...run.matchAll(/module: "\/([^"]+)"/g)].map((match) => match[1]);
  assert.ok(modules.length > 20);
  assert.deepEqual(modules.filter((file) => !existsSync(new URL(`../../${file}`, import.meta.url))), []);
});

test("every browser check file is run by run.mjs or used by another script", () => {
  const files = git("ls-files", "frontend/src/**/*.browser.ts", "frontend/src/**/*.browser.tsx", "frontend/src/*.browser.ts*");
  assert.ok(files.length > 20);
  const idle = [...new Set(files)].filter((file) => {
    if (run.includes(`"/${file.replace("frontend/", "")}"`)) return false;
    const name = file.split("/").at(-1).replace(/\.tsx?$/, "");
    const users = git("grep", "-lF", name, "--", "*.mjs", "*.cjs", "*.html", "*.browser.tsx", "*.test.ts");
    return users.every((user) => user === file);
  });
  assert.deepEqual(idle, [], "add these to CHECKS in scripts/browser-checks/run.mjs, or delete them");
});
