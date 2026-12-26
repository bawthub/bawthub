/**
 * The only way this server runs Git (TASK-3986).
 *
 * Bots can write to the repositories it reads, and a repository's own config can
 * name programs for Git to run: a file monitor, hooks, a clean filter, a diff
 * driver. Git here gets none of the server's credentials in its environment, and
 * those settings are switched off. The operator's own global config still applies.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { checkoutArgs } from "./checkoutGit";

const TIMEOUT_MS = 10_000;
const MAX_BUFFER = 8 * 1024 * 1024;

const PASSED_ENV = ["PATH", "HOME", "XDG_CONFIG_HOME", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR"];

const SAFE_CONFIG = [
  "safe.directory=*",
  // Unquoted paths: a quoted "caf\303\251.txt" would name no real file.
  "core.quotePath=false",
  "core.fsmonitor=false",
  "core.hooksPath=/dev/null",
  "log.showSignature=false",
].flatMap((setting) => ["-c", setting]);

/** Commands that can run a diff driver, and the flags that stop them. */
const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv"];
/** Dirty files inside a submodule are read with that submodule's own config, so only its commit is compared. */
const SUBMODULE_FLAG = "--ignore-submodules=dirty";
const COMMAND_FLAGS: Record<string, string[]> = {
  status: [SUBMODULE_FLAG],
  diff: [...DIFF_FLAGS, SUBMODULE_FLAG],
  log: DIFF_FLAGS,
  show: DIFF_FLAGS,
};
/** Commands that read working files through the repository's clean filters. */
const FILTERED = new Set(["status", "diff"]);

export type GitResult = { stdout: string; stderr: string; code: number | null };

function gitEnv(settings: [string, string][] = []): NodeJS.ProcessEnv {
  const env: Record<string, string> = {
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
  for (const name of PASSED_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  // Through the environment because a filter's name may hold "=", which `-c` splits on.
  if (settings.length) env.GIT_CONFIG_COUNT = String(settings.length);
  settings.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env as NodeJS.ProcessEnv;
}

/** Splits `-c x=y --literal-pathspecs status …` at the command. */
function splitCommand(args: string[]): { before: string[]; command: string; rest: string[] } {
  let index = 0;
  while (args[index]?.startsWith("-")) index += args[index] === "-c" ? 2 : 1;
  return { before: args.slice(0, index), command: args[index] ?? "", rest: args.slice(index + 1) };
}

type Raw = { error: (Error & { code?: unknown }) | null; stdout: Buffer; stderr: Buffer };

function exec(cwd: string, args: string[], env: NodeJS.ProcessEnv, timeout: number, maxBuffer: number): Promise<Raw> {
  return new Promise((resolve) => {
    execFile("git", [...SAFE_CONFIG, ...checkoutArgs(cwd), ...args], { cwd, encoding: "buffer", timeout, maxBuffer, env },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }));
  });
}

/** Kept answers of [filtersOff], each with the config files it was read from. */
const keptFilters = new Map<string, { files: string; settings: [string, string][] }>();
const MAX_KEPT_FILTERS = 200;
/** A file changed this recently could change again without its timestamp moving. */
const SETTLED_MS = 2_000;

/**
 * The exact version of every file a repository's own config is read from, found
 * afresh each time. Null when that can't be told, so the config is read again.
 */
async function configFiles(cwd: string): Promise<string | null> {
  try {
    let gitDir = checkoutArgs(cwd)[0]?.slice("--git-dir=".length);
    if (!gitDir) {
      const entry = path.join(cwd, ".git");
      gitDir = (await fs.stat(entry)).isDirectory() ? entry
        : path.resolve(cwd, /^gitdir: (.+?)\n?$/s.exec(await fs.readFile(entry, "utf8"))![1]);
    }
    const common = await fs.readFile(path.join(gitDir, "commondir"), "utf8").catch(missing);
    const files = [path.join(path.resolve(gitDir, common?.trimEnd() ?? ""), "config"), path.join(gitDir, "config.worktree")];
    const versions = await Promise.all(files.map(async (file) => {
      const stat = await fs.stat(file, { bigint: true }).catch(missing);
      if (stat && Date.now() - Number(stat.ctimeMs) < SETTLED_MS) throw new Error("just changed");
      return [file, stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":")];
    }));
    // Without a config of its own, Git may be reading an outer repository's.
    return versions[0][1] ? JSON.stringify(versions) : null;
  } catch {
    return null;
  }
}

function missing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}

/**
 * Settings that switch off every filter the repository itself defines. Git is
 * asked again whenever its config files changed; a config that includes another
 * file is never kept, since that file may be anywhere.
 */
async function filtersOff(cwd: string, timeout: number): Promise<[string, string][]> {
  // Before Git reads them, so a change during the read is a new version.
  const files = await configFiles(cwd);
  const kept = keptFilters.get(cwd);
  if (files && kept?.files === files) return kept.settings;
  const { settings, includes } = await readFilters(cwd, timeout);
  keptFilters.delete(cwd);
  if (files && !includes) keptFilters.set(cwd, { files, settings });
  if (keptFilters.size > MAX_KEPT_FILTERS) keptFilters.delete(keptFilters.keys().next().value!);
  return settings;
}

async function readFilters(cwd: string, timeout: number): Promise<{ settings: [string, string][]; includes: boolean }> {
  const listed = await exec(cwd, ["config", "--list", "--includes", "--show-scope", "--name-only", "-z"], gitEnv(), timeout, MAX_BUFFER);
  if (listed.error) throw listed.error;
  const tokens = listed.stdout.toString("utf8").split("\0");
  const names = new Set<string>();
  let includes = false;
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const [scope, key] = [tokens[index], tokens[index + 1]];
    if (scope === "system" || scope === "global" || scope === "command") continue;
    if (/^include(if)?\./i.test(key)) includes = true;
    const name = /^filter\.(.*)\.(?:clean|smudge|process|required)$/s.exec(key)?.[1];
    if (name !== undefined) names.add(name);
  }
  const settings = [...names].flatMap((name): [string, string][] => [
    [`filter.${name}.clean`, ""],
    [`filter.${name}.smudge`, ""],
    [`filter.${name}.process`, ""],
    [`filter.${name}.required`, "false"],
  ]);
  return { settings, includes };
}

async function start(cwd: string, args: string[], timeout: number, maxBuffer: number): Promise<Raw> {
  const { before, command, rest } = splitCommand(args);
  const settings = FILTERED.has(command) ? await filtersOff(cwd, timeout) : [];
  return exec(cwd, [...before, command, ...(COMMAND_FLAGS[command] ?? []), ...rest], gitEnv(settings), timeout, maxBuffer);
}

/** Runs Git and returns its exit code; a non-zero exit is often an answer (no upstream, not a repo). */
export async function runGit(cwd: string, args: string[], maxBuffer = MAX_BUFFER): Promise<GitResult> {
  const { error, stdout, stderr } = await start(cwd, args, TIMEOUT_MS, maxBuffer)
    .catch((cause: Error): Raw => ({ error: cause, stdout: Buffer.alloc(0), stderr: Buffer.from(cause.message) }));
  if (error?.code === "ENOENT") throw new Error("git is not installed in this container");
  const code = typeof error?.code === "number" ? error.code : error ? 1 : 0;
  return { stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8"), code };
}

/** Raw output with paths taken literally; rejects on any failure. */
export async function readGit(cwd: string, args: string[], options: { timeout: number; maxBuffer: number }): Promise<Buffer> {
  const { error, stdout } = await start(cwd, ["--literal-pathspecs", ...args], options.timeout, options.maxBuffer);
  if (error) throw error;
  return stdout;
}

/**
 * The first `maxBytes` of a blob, streamed: reading the whole blob through runGit
 * failed past its 8 MB buffer and the old side read as empty (all-new). A missing
 * ref (e.g. no HEAD version) reads as empty, not truncated.
 */
export function readBlob(cwd: string, ref: string, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolve) => {
    const child = spawn("git", [...SAFE_CONFIG, ...checkoutArgs(cwd), "cat-file", "blob", ref], {
      cwd, timeout: TIMEOUT_MS, env: gitEnv(), stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      chunks.push(chunk);
      size += chunk.length;
      if (size > maxBytes) {
        truncated = true;
        child.kill();
      }
    });
    child.on("error", () => resolve({ text: "", truncated: false }));
    child.on("close", (code) => {
      if (!truncated && code !== 0) {
        resolve({ text: "", truncated: false });
        return;
      }
      resolve({ text: Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8"), truncated });
    });
  });
}
