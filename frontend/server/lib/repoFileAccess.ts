/**
 * Who may read a file's current contents in the repos folder (TASK-4308). An
 * admin reads any of them. Anyone else reads only what Git tracks: the folder
 * also holds settings files with passwords, Git's own config and loose files.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Context } from "hono";
import { checkoutArgs } from "./checkoutGit";
import { readGit } from "./git";
import { requestUserIsAdmin } from "./identity/requestUser";
import type { MayRead } from "./readRepoFile";
import { pathInside } from "./repoFileBoundary";
import { toHostPath } from "./repoGit";

const LIMITS = { timeout: 10_000, maxBuffer: 1024 * 1024 };
const LIST_LIMITS = { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 };

/** The closest folder above `file`, within `root`, that is a Git checkout. */
async function checkoutOf(root: string, file: string): Promise<string | null> {
  for (let dir = path.dirname(file); pathInside(root, dir); dir = path.dirname(dir)) {
    if (await fs.lstat(path.join(dir, ".git")).then(() => true, () => false)) return dir;
    if (dir === path.dirname(dir)) break;
  }
  return null;
}

/** Where to run Git for a checkout: a linked one is registered under its host path, not its /repos one. */
async function gitFolder(checkout: string): Promise<string> {
  const host = await toHostPath(checkout);
  return host && checkoutArgs(host).length ? host : checkout;
}

/** Every file on disk in a checkout that Git tracks or would add; ignored files are left out. */
export async function listCheckoutFiles(checkout: string): Promise<string[]> {
  const cwd = await gitFolder(checkout);
  const list = async (...flags: string[]) =>
    (await readGit(cwd, ["ls-files", "-z", ...flags], LIST_LIMITS)).toString("utf8").split("\0").filter(Boolean);
  const [files, deleted] = await Promise.all([list("--cached", "--others", "--exclude-standard"), list("--deleted")]);
  const gone = new Set(deleted);
  return [...new Set(files)].filter((file) => !gone.has(file));
}

/** Whether Git tracks this file. `real` has no symlinks left; anything unclear is a no. */
async function isTracked(root: string, real: string): Promise<boolean> {
  const checkout = await checkoutOf(root, real);
  if (!checkout) return false;
  const file = path.relative(checkout, real);
  const cwd = await gitFolder(checkout);
  try {
    const listed = await readGit(cwd, ["ls-files", "-z", "--", file], LIMITS);
    return listed.toString("utf8").split("\0").includes(file);
  } catch {
    return false;
  }
}

/** The check a read for this person must pass, or null when they may read any file. */
export function fileCheck(c: Context): MayRead | null {
  return requestUserIsAdmin(c) ? null : isTracked;
}

export function refuseFile(c: Context): Response {
  const error = "Only an admin can open this file, because Git doesn't track it.";
  c.header("Cache-Control", "no-store");
  return c.json({ error, code: "admin_required", detail: error }, 403);
}
