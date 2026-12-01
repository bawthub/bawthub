import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { createRepoFileRoutes, DIRECTORY_PAGE_SIZE } from "./repos-files";

let root: string;
let sibling: string;
let app: ReturnType<typeof createRepoFileRoutes>;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "repo-files-"));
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
  app = createRepoFileRoutes(root, async (id) => id === "inside" ? { abs: path.join(root, "unregistered") } : { abs: os.tmpdir() });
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
