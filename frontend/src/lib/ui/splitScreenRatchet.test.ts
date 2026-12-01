import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  BASELINE_PATH,
  compare,
  findViolations,
  formatRegressions,
  inScope,
  LAYOUT_UTILITY_EXACT,
  LAYOUT_UTILITY_PREFIXES,
  scan,
  VIEWPORT_VARIANTS,
} from "./splitScreenRatchet";

const FRONTEND_ROOT = join(import.meta.dirname, "../../..");

test("every viewport variant × layout utility is caught (positive fixtures)", () => {
  const utilities = [...LAYOUT_UTILITY_PREFIXES.map((p) => `${p}4`), ...LAYOUT_UTILITY_EXACT];
  for (const v of VIEWPORT_VARIANTS) {
    for (const u of utilities) {
      assert.deepEqual(findViolations(`<div className="p-2 ${v}:${u}" />`), [`${v}:${u}`], `${v}:${u}`);
    }
  }
  assert.deepEqual(findViolations('cn("flex", "lg:grid-cols-[1fr_auto]", `md:w-[340px]`)'), [
    "lg:grid-cols-[1fr_auto]",
    "md:w-[340px]",
  ]);
  assert.deepEqual(findViolations('className="md:hover:hidden lg:!block xl:-w-2"'), [
    "md:hover:hidden",
    "lg:!block",
    "xl:-w-2",
  ]);
  assert.deepEqual(findViolations('className="hidden lg:flex dark:md:grid-cols-2 max-md:hidden"'), [
    "lg:flex",
    "dark:md:grid-cols-2",
    "max-md:hidden",
  ]);
});

test("container variants, non-layout utilities and look-alikes pass (negative fixtures)", () => {
  const clean = [
    '<div className="@md:grid-cols-2 @lg:flex-row @xl:hidden @sm:w-64" />',
    '<div className="md:p-4 lg:text-sm sm:gap-2 xl:rounded md:items-center" />',
    '<div className="md:inline-block lg:inline-grid md:gridline xl:blockquote" />',
    '<div className="grid-cols-2 flex-row hidden w-full max-w-sm" />',
    "const label = 'lg:'; // a bare variant",
    "const t = 'xsm:grid-cols-2 group/md:block'",
    '<div className="dark:@md:flex md:flexible lg:flex-1 md:flex-wrap" />',
  ];
  for (const src of clean) assert.deepEqual(findViolations(src), [], src);
});

test("scope is the routed app tree, excluding tests", () => {
  assert.equal(inScope("src/app/(app)/(dashboard)/tasks/page.tsx"), true);
  assert.equal(inScope("src/app/(app)/x/helpers.ts"), true);
  assert.equal(inScope("src/app/tools/ToolsPage.tsx"), true);
  assert.equal(inScope("src/app/integrations/IntegrationConnections.tsx"), true);
  assert.equal(inScope("src/app/system/Panel.tsx"), true);
  assert.equal(inScope("src/app/_components/Card.tsx"), true);
  assert.equal(inScope("src/app/toolsy/Other.tsx"), false);
  assert.equal(inScope("src/lib/ui/ViewportOverlay.tsx"), false);
  assert.equal(inScope("src/app/(app)/x/page.test.tsx"), false);
  assert.equal(inScope("src/app/(app)/x/thing.browser.tsx"), false);
  assert.equal(inScope("src/app/chat/ChatPanel.tsx"), false);
  assert.equal(inScope("src/app/(app)/x/styles.css"), false);
});

test("compare flags increases and new files, never decreases", () => {
  const regressions = compare({ "a.tsx": 3, "b.tsx": 2 }, { "a.tsx": 4, "b.tsx": 1, "c.tsx": 1 });
  assert.deepEqual(regressions, [
    { file: "a.tsx", baseline: 3, current: 4 },
    { file: "c.tsx", baseline: 0, current: 1 },
  ]);
  const msg = formatRegressions(regressions);
  assert.match(msg, /@sm:\/@md:/);
  assert.match(msg, /Overlays and split screen/);
});

test("no routed page adds viewport-variant layout classes beyond the baseline", () => {
  const baseline = JSON.parse(readFileSync(join(FRONTEND_ROOT, BASELINE_PATH), "utf8")) as Record<string, number>;
  const regressions = compare(baseline, scan(FRONTEND_ROOT));
  assert.equal(regressions.length, 0, regressions.length ? formatRegressions(regressions) : "");
});
