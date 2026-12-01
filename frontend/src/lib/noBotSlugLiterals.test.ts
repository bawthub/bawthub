/**
 * TASK-1329 §11 guardrail: code never branches on a bot slug; behaviour comes
 * from bot tags/data (src/lib/botTags.ts). Every string literal in src/ and
 * server/ is checked against the deployed roster. Comments and JSX copy don't
 * count; tests and isolated visual fixtures (*.browser.tsx) may name bots.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import type { AgentHarness } from "./agentHarness";

const frontendRoot = fileURLToPath(new URL("../..", import.meta.url));

// The DB is the source of truth for bots, so the roster is listed here (and in
// llm-bawt tests/test_no_bot_slug_literals.py). Add a new bot's slug when it is created.
const ROSTER = ["al", "byte", "caid", "codex", "gavel", "loopy", "mira", "nova", "qlocal", "rook", "snark", "vex"];
// `codex` is a bot and a harness; the harness name is code vocabulary.
const HARNESS_VOCABULARY = ["codex", "claude-code"] satisfies AgentHarness[];
const CHECKED = new Set(ROSTER.filter((slug) => !(HARNESS_VOCABULARY as string[]).includes(slug)));

// "<file under frontend/>:<slug>" -> count, each with the reason it is not a bot lookup.
const ALLOWED: Record<string, { count: number; reason: string }> = {
};

const isTestOrFixture = (name: string) => /\.test\.m?tsx?$/.test(name) || /\.browser\.tsx$/.test(name);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.m?tsx?$/.test(entry.name) && !isTestOrFixture(entry.name) ? [path] : [];
  });
}

function slugLiterals(file: string, text: string, slugs: Set<string>): Array<{ line: number; slug: string }> {
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const found: Array<{ line: number; slug: string }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const slug = node.text.trim().toLowerCase();
      if (slugs.has(slug)) found.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, slug });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("the scanner flags string literals and ignores comments, JSX copy and partial matches", () => {
  const text = [
    "// comment naming \"mira\"",
    "/** doc naming 'nova' */",
    "const hidden = (slug: string) => slug === 'Mira' || slug === `nova` || slug === \"vexed\";",
    "export const Banner = () => <p>Mira is private</p>;",
  ].join("\n");
  assert.deepEqual(slugLiterals("x.tsx", text, new Set(["mira", "nova", "vex"])), [
    { line: 3, slug: "mira" },
    { line: 3, slug: "nova" },
  ]);
});

test("harness vocabulary is not treated as a bot slug", () => {
  assert.ok(ROSTER.includes("codex") && !CHECKED.has("codex"));
  for (const slug of ["mira", "nova", "qlocal"]) assert.ok(CHECKED.has(slug), slug);
});

test("src and server name no bot slug beyond the reasoned allowlist", () => {
  const counts = new Map<string, number>();
  const where: string[] = [];
  for (const path of [...sources(join(frontendRoot, "src")), ...sources(join(frontendRoot, "server"))]) {
    const file = relative(frontendRoot, path);
    for (const { line, slug } of slugLiterals(file, readFileSync(path, "utf8"), CHECKED)) {
      const key = `${file}:${slug}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if ((counts.get(key) ?? 0) > (ALLOWED[key]?.count ?? 0)) where.push(`${file}:${line} "${slug}"`);
    }
  }
  assert.deepEqual(where, [], "bot-slug literal in code; read bot tags/data instead (src/lib/botTags.ts)");
  const stale = Object.entries(ALLOWED).filter(([key, { count }]) => (counts.get(key) ?? 0) < count);
  assert.deepEqual(stale, [], "ALLOWED is larger than the code; shrink these entries");
});
