import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fsp, { mkdtemp, mkdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readWorktreeFile } from "../lib/readRepoFile";
import test, { after, before, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";
import { createRepoFileRoutes, DIRECTORY_PAGE_SIZE } from "./repos-files";

let root: string;
let sibling: string;
let app: Hono<AppEnv>;
let member: Hono<AppEnv>;

/** The routes as an admin, or someone who isn't one, reaches them. */
function signedIn(role: "admin" | "user") {
  const signed = new Hono<AppEnv>();
  signed.use("*", async (c, next) => {
    setSignInStatus(c, "user");
    setRequestUser(c, { id: "alice", email: null, via: "session", role });
    await next();
  });
  signed.route("/", createRepoFileRoutes(root, async (id) => id === "inside" ? { abs: path.join(root, "unregistered") }
    : id === "project" ? { abs: path.join(root, "project") } : { abs: os.tmpdir() }));
  return signed;
}

before(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "repo-files-")));
  sibling = `${root}-sibling`;
  await mkdir(sibling);
  await writeFile(path.join(sibling, "secret"), "outside bytes must never be returned");
  await mkdir(path.join(root, "unregistered"));
  await mkdir(path.join(root, ".hidden"));
  await writeFile(path.join(root, "unregistered", "clean.txt"), "unchanged\n");
  await writeFile(path.join(root, ".ignored"), "visible without Git\n");
  await writeFile(path.join(root, " spaces # % 雪 "), "exact name\n");
  await writeFile(path.join(root, "empty"), "");
  await writeFile(path.join(root, "binary"), Buffer.from([1, 0, 2]));
  await symlink("unregistered/clean.txt", path.join(root, "internal-link"));
  await symlink(sibling, path.join(root, "escape"));
  await symlink("loop", path.join(root, "loop"));
  const project = path.join(root, "project");
  await mkdir(path.join(project, "sub"), { recursive: true });
  execFileSync("git", ["init", "--quiet", project]);
  await writeFile(path.join(project, ".gitignore"), ".env\n");
  await writeFile(path.join(project, ".env"), "PASSWORD=sample\n");
  await writeFile(path.join(project, "sub", "code[1].ts"), "tracked\n");
  await writeFile(path.join(project, "sub", "code1.ts"), "loose\n");
  execFileSync("git", ["--literal-pathspecs", "add", ".gitignore", "sub/code[1].ts"], { cwd: project });
  await symlink(".git", path.join(project, "git-link"));
  app = signedIn("admin");
  member = signedIn("user");
});
after(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(sibling, { recursive: true, force: true });
});
const url = (endpoint: string, file = "") => `/api/repos/files/${endpoint}?${new URLSearchParams({ path: file })}`;
type FileBody = { kind: string; text: string; truncated: boolean };
type TreeBody = { entries: Array<{ name: string; path: string; kind: string }>; truncated: boolean; nextOffset: number | null };
const json = async <T,>(response: Response): Promise<T> => await response.json() as T;

test("lazy root listing includes dot, ignored, ordinary and unregistered entries", async () => {
  const response = await app.request(url("tree"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await json<TreeBody>(response);
  assert.equal(body.truncated, false);
  assert.ok(body.entries.some((e: { name: string }) => e.name === ".ignored"));
  assert.ok(body.entries.some((e: { name: string }) => e.name === ".hidden"));
  assert.ok(body.entries.some((e: { name: string; kind: string }) => e.name === "unregistered" && e.kind === "directory"));
  assert.ok(!body.entries.some((e: { name: string }) => e.name === "clean.txt"));
  const exact = await app.request(url("content", " spaces # % 雪 "));
  assert.equal((await json<FileBody>(exact)).text, "exact name\n");
});

test("current text, empty, binary, missing and nonregular files are distinct", async () => {
  const text = await json<FileBody>(await app.request(url("content", "unregistered/clean.txt")));
  assert.deepEqual(text, { kind: "text", text: "unchanged\n", truncated: false, path: "unregistered/clean.txt", source: "Current filesystem", byteLimit: 1_000_000 });
  assert.equal((await json<FileBody>(await app.request(url("content", "empty")))).text, "");
  assert.equal((await json<FileBody>(await app.request(url("content", "binary")))).kind, "binary");
  assert.equal((await app.request(url("content", "missing"))).status, 404);
  assert.equal((await json<FileBody>(await app.request(url("content", "unregistered")))).kind, "unsupported");
});

test("traversal, absolute, NUL and symlink escapes cannot disclose bytes", async () => {
  for (const value of ["../outside", "/etc/passwd", "a\0b", "C:\\Windows\\outside"]) {
    assert.equal((await app.request(url("content", value))).status, 400, value);
    assert.equal((await app.request(url("tree", value))).status, 400, value);
  }
  for (const value of ["internal-link", "escape/secret", "loop"]) {
    const response = await app.request(url("content", value));
    assert.ok(!("text" in await json<object>(response)), value);
  }
  assert.equal((await app.request(url("tree", "escape"))).status, 404);
  assert.equal((await app.request("/api/repos/outside/file?file=anything")).status, 404);
  assert.equal((await json<FileBody>(await app.request("/api/repos/inside/file?file=clean.txt"))).text, "unchanged\n");
});

test("reads are byte-bounded and mark only oversized text truncated", async () => {
  await writeFile(path.join(root, "large"), "x".repeat(1_000_000));
  let body = await json<FileBody>(await app.request(url("content", "large")));
  assert.equal(body.text.length, 1_000_000);
  assert.equal(body.truncated, false);
  await writeFile(path.join(root, "large"), "x".repeat(1_000_001));
  body = await json<FileBody>(await app.request(url("content", "large")));
  assert.equal(body.text.length, 1_000_000);
  assert.equal(body.truncated, true);
});

test("directory responses are bounded, lazy and explicitly paginated", async () => {
  const dir = path.join(root, "many");
  await mkdir(dir);
  await Promise.all(Array.from({ length: DIRECTORY_PAGE_SIZE + 2 }, (_, i) => writeFile(path.join(dir, `entry-${i}`), "")));
  const first = await json<TreeBody>(await app.request(url("tree", "many")));
  assert.equal(first.entries.length, DIRECTORY_PAGE_SIZE);
  assert.equal(first.truncated, true);
  assert.equal(first.nextOffset, DIRECTORY_PAGE_SIZE);
  const second = await json<TreeBody>(await app.request(`${url("tree", "many")}&offset=${first.nextOffset}`));
  assert.equal(second.entries.length, 2);
  assert.equal(second.nextOffset, null);
  assert.equal(new Set([...first.entries, ...second.entries].map((e: { path: string }) => e.path)).size, DIRECTORY_PAGE_SIZE + 2);
  assert.equal((await app.request(`${url("tree")}&offset=100001`)).status, 400);
});

test("a long folder is one ordered list across its pages, and says how much is left", async () => {
  const dir = path.join(root, "long");
  await mkdir(path.join(dir, "zz-folder"), { recursive: true });
  const name = (i: number) => `file-${String(i).padStart(4, "0")}`;
  await Promise.all(Array.from({ length: DIRECTORY_PAGE_SIZE + 2 }, (_, i) => writeFile(path.join(dir, name(i)), "")));
  const first = await json<TreeBody & { remaining: number }>(await app.request(url("tree", "long")));
  assert.equal(first.entries[0].name, "zz-folder");
  assert.equal(first.entries.at(-1)!.name, name(DIRECTORY_PAGE_SIZE - 2));
  assert.equal(first.remaining, 3);
  const second = await json<TreeBody & { remaining: number }>(await app.request(`${url("tree", "long")}&offset=${first.nextOffset}`));
  assert.deepEqual(second.entries.map((entry) => entry.name), [-1, 0, 1].map((i) => name(DIRECTORY_PAGE_SIZE + i)));
  assert.equal(second.remaining, 0);
});

test("one repository's folders list from its own root and never lead outside it", async () => {
  const listing = (id: string, folder: string) => app.request(`/api/repos/${id}/files/tree?${new URLSearchParams({ path: folder })}`);
  const top = await listing("project", "");
  assert.equal(top.headers.get("cache-control"), "no-store");
  assert.deepEqual((await json<TreeBody>(top)).entries.map((entry) => [entry.path, entry.kind]),
    [[".git", "directory"], ["sub", "directory"], [".env", "file"], [".gitignore", "file"], ["git-link", "symlink"]]);
  assert.deepEqual((await json<TreeBody>(await listing("project", "sub"))).entries.map((entry) => entry.path).sort(),
    ["sub/code1.ts", "sub/code[1].ts"]);
  assert.equal((await listing("project", "gone")).status, 404);
  assert.equal((await listing("project", "../unregistered")).status, 400);
  assert.equal((await listing("project", "git-link")).status, 400);
  assert.equal((await listing("outside", "")).status, 404);
});

test("searching a repository finds tracked and new files, not ignored or deleted ones", async () => {
  const search = (q: string, id = "project") => app.request(`/api/repos/${id}/files/search?${new URLSearchParams({ q })}`);
  assert.deepEqual(await json(await search("SUB/code")), { paths: ["sub/code[1].ts", "sub/code1.ts"].sort((a, b) => a.localeCompare(b)), total: 2 });
  assert.deepEqual(await json(await search(".env")), { paths: [], total: 0 });
  const tracked = path.join(root, "project", "sub", "code[1].ts");
  await rename(tracked, `${tracked}-kept`);
  try {
    assert.deepEqual((await json<{ paths: string[] }>(await search("code[1].ts"))).paths, ["sub/code[1].ts-kept"]);
  } finally { await rename(`${tracked}-kept`, tracked); }
  assert.equal((await search(" ")).status, 400);
  assert.equal((await search("a", "outside")).status, 404);
});

test("someone who isn't an admin opens only files Git tracks", async () => {
  const tracked = await member.request(url("content", "project/sub/code[1].ts"));
  assert.equal((await json<FileBody>(tracked)).text, "tracked\n");
  assert.equal((await member.request("/api/repos/project/file?file=.gitignore")).status, 200);
  const closed = ["project/.env", "project/sub/code1.ts", "project/.git/config", "project/git-link/config", "unregistered/clean.txt", ".ignored"];
  for (const file of closed) {
    const refused = await member.request(url("content", file));
    assert.equal(refused.status, 403, file);
    const body = await json<{ error: string; text?: string }>(refused);
    assert.match(body.error, /^Only an admin can open this file/);
    assert.ok(!("text" in body), file);
    assert.equal((await app.request(url("content", file))).status, 200, file);
  }
  for (const file of [".env", ".git/config"]) {
    assert.equal((await member.request(`/api/repos/project/file?file=${file}`)).status, 403, file);
  }
  assert.equal((await member.request(url("content", "project/missing"))).status, 404);
  assert.equal((await member.request(url("tree", "project"))).status, 200);
});

test("the check is about the file that was opened, even if its folder is swapped", async () => {
  const dir = path.join(root, "swap");
  await mkdir(path.join(dir, "secret"), { recursive: true });
  await mkdir(path.join(dir, "plain"));
  await writeFile(path.join(dir, "secret", "a"), "secret\n");
  await writeFile(path.join(dir, "plain", "a"), "plain\n");
  await symlink("secret", path.join(dir, "link"));
  const asked: string[] = [];
  const read = await readWorktreeFile(root, "swap/link/a", async (_, real) => {
    asked.push(path.basename(path.dirname(real)));
    await symlink("plain", path.join(dir, "next"));
    await rename(path.join(dir, "next"), path.join(dir, "link"));
    return true;
  });
  assert.deepEqual(asked, ["secret"]);
  assert.deepEqual(read, { kind: "text", text: "secret\n", truncated: false });
  assert.deepEqual(await readWorktreeFile(root, "swap/link/a", async () => false), { kind: "refused" });
});

test("a folder swapped at any moment never shows a file outside the root", async () => {
  // Swapped from the first look at the file until it is open, then put back.
  const outside = path.join(sibling, "sub");
  await mkdir(outside);
  await writeFile(path.join(outside, "a"), "outside\n");
  const repo = path.join(root, "raced");
  await mkdir(path.join(repo, "sub"), { recursive: true });
  await writeFile(path.join(repo, "sub", "a"), "inside\n");
  const { open, lstat } = fsp;
  for (const [swapped, to] of [[path.join(repo, "sub"), outside], [repo, sibling]] as const) {
    let away = false;
    let raced = 0;
    const swap = async () => {
      if (away) return;
      away = true;
      raced += 1;
      await rename(swapped, `${swapped}-kept`);
      await symlink(to, swapped);
    };
    const looking = mock.method(fsp, "lstat", async (...args: Parameters<typeof lstat>) => { await swap(); return lstat(...args); });
    const opening = mock.method(fsp, "open", async (...args: Parameters<typeof open>) => {
      await swap();
      try {
        return await open(...args);
      } finally {
        await rm(swapped);
        await rename(`${swapped}-kept`, swapped);
        away = false;
      }
    });
    try {
      assert.deepEqual(await readWorktreeFile(repo, "sub/a"), { kind: "unsupported" }, swapped);
      assert.equal(raced, 1);
    } finally {
      looking.mock.restore();
      opening.mock.restore();
    }
  }
  assert.deepEqual(await readWorktreeFile(repo, "sub/a"), { kind: "text", text: "inside\n", truncated: false });
});
