/**
 * Split-screen ratchet (TASK-1596).
 *
 * Pages under the routed app tree render inside the workspace pane, which is a
 * `container-type: inline-size` box (`.workspace-route`). With chat pinned on a
 * wide monitor the viewport is `xl` while the pane is ~760px, so viewport
 * variants (`sm:`…`2xl:`) on layout utilities fire at half width. Use container
 * variants (`@sm:`, `@lg:`, …) instead.
 *
 * The guard counts viewport-variant layout utilities per file and fails if any
 * file's count rises above the checked-in baseline, or a file not in the
 * baseline has any. The baseline may only go down.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * Scanned scope, relative to `frontend/`: the routed app tree plus the shared
 * trees whose components render inside the pane.
 */
export const SCOPE_ROOTS = [
  "src/app/(app)",
  "src/app/tools",
  "src/app/integrations",
  "src/app/system",
  "src/app/_components",
] as const;
export const SCOPE_EXTENSIONS = [".tsx", ".ts"] as const;
/** Test and fixture files are not rendered pages. */
const EXCLUDED_FILE = /\.(test|browser)\.tsx?$/;

export const VIEWPORT_VARIANTS = ["sm", "md", "lg", "xl", "2xl"] as const;
/**
 * Layout utilities that change pane layout. Prefix entries match the utility
 * and any value (`w-64`, `w-[340px]`); exact entries must end the class.
 */
export const LAYOUT_UTILITY_PREFIXES = ["grid-cols-", "col-span-", "w-", "max-w-", "basis-"] as const;
export const LAYOUT_UTILITY_EXACT = [
  "flex-row",
  "flex-row-reverse",
  "flex-col",
  "flex-col-reverse",
  "flex",
  "inline-flex",
  "hidden",
  "block",
  "grid",
] as const;

export const BASELINE_PATH = "src/lib/ui/splitScreenRatchet.baseline.json";
export const FIX_HINT =
  "Use container variants (@sm:/@md:/@lg:/@xl:) instead of viewport variants: the workspace pane is " +
  "`container-type: inline-size`, so viewport breakpoints fire at half width with chat pinned. " +
  "See ui-ux-guidelines → \"Overlays and split screen\".";

// A whole class token with a viewport variant (`md:`, `max-md:`) anywhere in
// its variant chain (`dark:md:`, `md:hover:`). The lookbehind keeps container
// variants (`@md:`) and named groups (`group/md:`) out.
const TOKEN =
  /(?<![\w@:/[-])((?:[\w-]+:)*?(?:max-)?(?:sm|md|lg|xl|2xl):(?:[\w-]+:)*!?([\w[\]./%#()-]+))/g;

function isLayoutUtility(utility: string): boolean {
  const u = utility.startsWith("-") ? utility.slice(1) : utility;
  if ((LAYOUT_UTILITY_EXACT as readonly string[]).includes(u)) return true;
  return LAYOUT_UTILITY_PREFIXES.some((p) => u.startsWith(p) && u.length > p.length);
}

/** Every viewport-variant layout class in `source`, in order. */
export function findViolations(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(TOKEN)) {
    if (isLayoutUtility(m[2])) out.push(m[1]);
  }
  return out;
}

export function inScope(relPath: string): boolean {
  const p = relPath.split(sep).join("/");
  return (
    SCOPE_ROOTS.some((root) => p.startsWith(`${root}/`)) &&
    SCOPE_EXTENSIONS.some((ext) => p.endsWith(ext)) &&
    !EXCLUDED_FILE.test(p)
  );
}

function walk(dir: string, acc: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, acc);
    else acc.push(full);
  }
  return acc;
}

/** Current counts for every in-scope file with at least one violation. */
export function scan(frontendRoot: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const full of SCOPE_ROOTS.flatMap((root) => walk(join(frontendRoot, root), []))) {
    const rel = relative(frontendRoot, full).split(sep).join("/");
    if (!inScope(rel)) continue;
    const n = findViolations(readFileSync(full, "utf8")).length;
    if (n > 0) counts[rel] = n;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

export type Regression = { file: string; baseline: number; current: number };

/** Files whose count went up, including new files (baseline 0). */
export function compare(baseline: Record<string, number>, current: Record<string, number>): Regression[] {
  return Object.entries(current)
    .filter(([file, n]) => n > (baseline[file] ?? 0))
    .map(([file, n]) => ({ file, baseline: baseline[file] ?? 0, current: n }));
}

export function formatRegressions(regressions: Regression[]): string {
  const lines = regressions.map(
    (r) => `  ${r.file}: ${r.current} viewport-variant layout classes (baseline ${r.baseline})`,
  );
  return `Split-screen ratchet failed:\n${lines.join("\n")}\n${FIX_HINT}\n` +
    `If you removed some, lower the baseline: npx tsx src/lib/ui/splitScreenRatchet.ts --write`;
}

// `npx tsx src/lib/ui/splitScreenRatchet.ts [--write]` from frontend/.
// --write only lowers the baseline; it refuses while any file regressed.
if (process.argv[1]?.endsWith("splitScreenRatchet.ts")) {
  const root = process.cwd();
  const baseline = JSON.parse(readFileSync(join(root, BASELINE_PATH), "utf8")) as Record<string, number>;
  const current = scan(root);
  const regressions = compare(baseline, current);
  if (regressions.length) {
    console.error(formatRegressions(regressions));
    process.exit(1);
  }
  if (process.argv.includes("--write")) {
    writeFileSync(join(root, BASELINE_PATH), `${JSON.stringify(current, null, 2)}\n`);
    console.log(`Baseline written: ${Object.keys(current).length} files.`);
  } else {
    console.log("Split-screen ratchet OK.");
  }
}
