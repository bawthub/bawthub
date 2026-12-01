"use strict";

// Loaded both by repo entrypoints and the bridge's Node preload. No dependencies:
// admission must happen before a compiler, test worker, or database is started.
const fs = require("node:fs");
const path = require("node:path");

function isBridge(env = process.env) {
  return env.BAWT_AGENT_BRIDGE === "1" || Boolean(env.BRIDGE_BROKER_TOKEN_FILE);
}

const VALUE_OPTIONS = new Set([
  "--node-arg", "--file-wall-ms", "--import", "--require", "-r", "--loader", "--experimental-loader",
  "--test-name-pattern", "--test-skip-pattern", "--test-reporter", "--test-reporter-destination",
  "--test-concurrency", "--test-timeout", "--test-shard", "--test-isolation",
  "--conditions", "-C", "--inspect-port", "--env-file", "--env-file-if-exists",
  "--config", "-c", "--root", "--dir", "--project", "-p", "--workspace",
  "--reporter", "--outputFile", "--testNamePattern", "-t", "--exclude", "--include",
  "--pool", "--maxWorkers", "--minWorkers", "--environment", "--mode", "--coverage.reportsDirectory",
  "--shard", "--sequence.seed", "--retry", "--bail", "--testTimeout", "--hookTimeout",
  "--watchExclude", "--changed", "--related",
  "--types", "--lib", "--target", "--module", "--moduleResolution", "--outDir", "--outFile",
  "--rootDir", "--baseUrl", "--jsx", "--typeRoots", "--tsBuildInfoFile",
].map((name) => name.toLowerCase()));
const BOOLEAN_OPTIONS = new Set([
  "--test", "--native-test", "--memory-guarded-reentry", "--watch", "-w", "--run",
  "--help", "-h", "--version", "-v", "--coverage", "--passWithNoTests", "--globals",
  "--isolate", "--no-isolate", "--fileParallelism", "--no-file-parallelism",
  "--allowOnly", "--logHeapUsage", "--silent", "--disableConsoleIntercept",
  "--experimental-test-module-mocks", "--experimental-test-coverage", "--test-only",
  "--test-force-exit", "--test-update-snapshots", "--enable-source-maps",
  "--no-warnings", "--trace-warnings", "--trace-deprecation", "--no-deprecation", "--throw-deprecation",
  "--experimental-strip-types", "--experimental-transform-types", "--no-experimental-strip-types",
  "--experimental-vm-modules",
  "--noEmit", "--strict", "--skipLibCheck", "--esModuleInterop", "--allowJs", "--checkJs",
  "--incremental", "--composite", "--declaration", "--emitDeclarationOnly",
  "--pretty", "--listFiles", "--listFilesOnly", "--listEmittedFiles", "--showConfig",
  "--extendedDiagnostics", "--diagnostics", "--watch", "--build", "-b",
  "--inspect", "--inspect-brk",
].map((name) => name.toLowerCase()));

/** Unknown switches conservatively own their next token; option values are never file focus. */
function parseOptions(args, { caseInsensitive = false } = {}) {
  const operands = [];
  const options = new Set();
  let informational = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      operands.push(arg);
      continue;
    }
    const rawName = arg.split("=", 1)[0];
    const name = caseInsensitive ? rawName.toLowerCase() : rawName;
    options.add(name);
    if (["--help", "-h", "--version", "-v"].includes(name)) informational = true;
    if (arg.includes("=")) continue;
    if (VALUE_OPTIONS.has(name.toLowerCase())) i++;
    else if (BOOLEAN_OPTIONS.has(name.toLowerCase())) {
      if (caseInsensitive && ["true", "false"].includes(args[i + 1])) i++;
    } else if (args[i + 1] && !args[i + 1].startsWith("-")) i++;
  }
  return { operands, options, informational };
}

function canonical(file) {
  try { return fs.realpathSync(file); } catch { return path.resolve(file); }
}

/** Mirrors package test's src/server discovery, and the PG runner's server subset. */
function testInventory(root) {
  const frontend = [];
  const pg = [];
  function walk(directory) {
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory() && !["node_modules", ".git", "dist"].includes(entry.name)) walk(file);
      else if (entry.isFile() && /\.test\.(?:ts|tsx|mts)$/.test(entry.name)) {
        frontend.push(canonical(file));
        if (file.startsWith(path.join(root, "server") + path.sep) && entry.name.endsWith(".pg.test.ts")) {
          pg.push(canonical(file));
        }
      }
    }
  }
  walk(path.join(root, "src"));
  walk(path.join(root, "server"));
  return { frontend, pg };
}

function explicitFile(operand, cwd, typecheck = false) {
  if (/[*?[\]{}!]/.test(operand)) return null;
  if (!(typecheck ? /\.(?:[cm]?ts|tsx)$/i : /\.(?:[cm]?[jt]s|[jt]sx)$/i).test(operand)) return null;
  const file = path.resolve(cwd, operand);
  try { return fs.statSync(file).isFile() ? canonical(file) : null; }
  catch { return null; }
}

/**
 * argv/execArgv have Node's process shapes (not a shell command string). A null
 * result means allowed; otherwise the result names the heavy operation.
 */
function classify({ argv = process.argv, execArgv = process.execArgv, cwd = process.cwd() } = {}) {
  const cli = argv[1] || "";
  const base = path.basename(cli);
  let kind;
  let args = argv.slice(2);
  const nativeTest = execArgv.includes("--test");
  if (nativeTest) {
    kind = "test";
    // In `node --test file`, argv[1] is the first file, not a runner CLI.
    args = [...execArgv, ...argv.slice(1)];
  } else if (base === "run-pg-tests.mjs") kind = "pg";
  else if (base === "run-strict-node-tests.mjs") kind = "test";
  else if (/^(?:tsc(?:\.js)?|_tsc\.js|run-typecheck\.cjs)$/.test(base)) kind = "tsc";
  else if (/^vitest(?:\.[cm]?js)?$/.test(base) || /[/\\]vitest[/\\].*(?:cli|vitest)\.[cm]?js$/.test(cli)) {
    kind = "vitest";
    if (["run", "watch", "dev", "related", "bench", "list"].includes(args[0])) args = args.slice(1);
  } else if (/^tsx(?:\.[cm]?js)?$/.test(base) || /[/\\]tsx[/\\]dist[/\\]cli\.[cm]?js$/.test(cli)) {
    // Ordinary `tsx watch server/index.ts` is not a check.
    if (!parseOptions(args).options.has("--test")) return null;
    kind = "test";
  } else return null;

  // TypeScript accepts case-insensitive option names and explicit boolean values.
  const parsed = parseOptions(args, { caseInsensitive: kind === "tsc" });
  if (parsed.informational) return null;
  if (kind === "pg") return "full PostgreSQL test suite"; // This runner always discovers all files.
  if (kind === "tsc") {
    if (parsed.options.has("--project") || parsed.options.has("-p") ||
        parsed.options.has("--build") || parsed.options.has("-b") ||
        !parsed.operands.length || parsed.operands.some((arg) => !explicitFile(arg, cwd, true))) {
      return "project TypeScript check";
    }
    return null;
  }
  const files = parsed.operands.map((arg) => explicitFile(arg, cwd));
  // A directory, glob or substring filter is not an explicit file-scoped run.
  if (!files.length || files.some((file) => !file)) return "unfocused frontend test suite";
  const selected = new Set(files);
  const inventory = testInventory(path.resolve(__dirname, ".."));
  if (inventory.frontend.length && inventory.frontend.every((file) => selected.has(file))) return "full frontend test suite";
  if (inventory.pg.length && inventory.pg.every((file) => selected.has(file))) return "full PostgreSQL test suite";
  const unit = inventory.frontend.filter((file) => !file.endsWith(".pg.test.ts"));
  if (unit.length && unit.every((file) => selected.has(file))) return "full frontend unit test suite";
  return null;
}

function shellQuote(value) {
  return /^[\w./:=@+-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

/** Throw before main; the image preload or repo entrypoint owns error presentation. */
function check({ argv = process.argv, execArgv = process.execArgv, cwd = process.cwd(), env = process.env } = {}) {
  // BAWT_HEAVY_QUEUE is not a bridge bypass, even when both markers are set.
  if (!isBridge(env)) return null;
  const operation = classify({ argv, execArgv, cwd });
  if (!operation) return null;
  const command = [argv[0] || "node", ...execArgv, ...argv.slice(1)].map(shellQuote).join(" ");
  const error = new Error(
    `TASK-2074: refusing ${operation} inside the agent bridge before workers start.\n` +
    `Run it in the capped heavy queue instead:\n` +
    `  heavy-queue submit --cwd "$PWD" --image <test-image> ` +
    `--notify-url <service-url> --notify-bot <requester> -- ${command}\n` +
    `Use an explicit focused test/source file for local bridge checks.`
  );
  error.code = "BAWT_HEAVY_CHECK_REFUSED";
  throw error;
}

module.exports = { check, classify, isBridge, parseOptions, testInventory };
