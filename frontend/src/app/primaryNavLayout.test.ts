import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");

test("sidebar header follows the measured primary nav height without extra vertical padding", () => {
  const source = readFileSync(new URL("./AppMainNav.tsx", import.meta.url), "utf8");
  const header = source.match(/className="([^"]*app-top-nav-capsule-merge-down[^"]*)"/)?.[1] ?? "";
  assert.match(header, /h-\[var\(--app-top-bar-height,var\(--app-nav-height,46px\)\)\]/);
  assert.doesNotMatch(header, /\b(?:min-h-|py-|pt-|pb-)/);
});

test("shared nav height preserves fractional pixels for a continuous border at zoom", () => {
  const source = readFileSync(new URL("./useShellMetrics.ts", import.meta.url), "utf8");
  assert.match(source, /"--app-top-bar-height", `\$\{panel\.getBoundingClientRect\(\)\.height\}px`/);
  assert.doesNotMatch(source, /Math\.(?:round|ceil|floor)\(panel\.getBoundingClientRect\(\)\.height\)/);
  assert.match(source, /setProperty\("--app-nav-height", `\$\{bar\.getBoundingClientRect\(\)\.height\}px`\)/);
});

test("primary nav spans the remaining route pane without subtracting sidebar width", () => {
  const rules = [...css.matchAll(/\.app-primary-nav-dock\s*\{([^}]+)\}/g)];
  // No desktop breakpoint may reintroduce the shortened capsule.
  assert.equal(rules.length, 1);
  const declarations = rules[0][1];
  assert.match(declarations, /(?:^|;)\s*width:\s*calc\(100vw - var\(--workspace-route-pane-left, 0px\)\);/);
  assert.match(declarations, /max-width:\s*calc\(100vw - var\(--workspace-route-pane-left, 0px\)\);/);
  assert.doesNotMatch(declarations, /max-content|--app-right-panel-width/);
});

test("joined outline follows the real rail width and leaves existing glass surfaces intact", () => {
  const source = readFileSync(new URL("./AppMainNav.tsx", import.meta.url), "utf8");
  assert.match(source, /className="app-nav-joined-outline"/);
  assert.match(source, /app-top-nav-capsule-merge-down nav-fade-left/);
  assert.match(source, /app-top-nav-capsule-glass-airy app-top-nav-capsule-merge-up/);
  const rules = [...css.matchAll(/\.app-nav-joined-outline[^{}]*\{([^}]+)\}/g)];
  assert.equal(rules.length, 4);
  for (const [, declarations] of rules) {
    assert.doesNotMatch(declarations, /(?:background|backdrop-filter|box-shadow)\s*:/);
  }
  assert.match(rules[0][1], /grid-template-columns: minmax\(0, 1fr\) max-content/);
  assert.match(rules[1][1], /grid-area: 1 \/ 1 \/ 2 \/ 3/);
  assert.match(rules[2][1], /grid-area: 2 \/ 2/);
  const bridge = rules[3][1];
  assert.match(bridge, /grid-area: 2 \/ 1/);
  assert.match(bridge, /top: -1px/);
  assert.match(bridge, /margin-right: -1px/);
  assert.match(bridge, /border-top: 1px solid rgba\(125, 211, 252, 0\.18\)/);
  assert.match(bridge, /pointer-events: none/);
});

test("overlay clearance is scrollable at every width, not only on phones", () => {
  const rules = [...css.matchAll(/\.app-primary-nav-scroll-content::after\s*\{([^}]+)\}/g)];
  assert.equal(rules.length, 1);
  assert.match(rules[0][1], /flex:\s*0 0 var\(--app-right-panel-width, 0px\)/);
  // The clearance rule follows the dock directly at root, outside media blocks.
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(withoutComments, /\.app-primary-nav-dock\s*\{[^}]+\}\s*\.app-primary-nav-scroll-content::after\s*\{/);
});

test("folding the menu lets the avatar toolbar move up, clear of the reopen tabs (TASK-3580)", () => {
  const nav = readFileSync(new URL("./useMenuPanels.ts", import.meta.url), "utf8");
  assert.match(nav, /toggleAttribute\("data-primary-nav-hidden", leftHidden\)/);
  assert.match(nav, /toggleAttribute\("data-bot-rail-hidden", rightHidden\)/);
  // No fallback on the default, so a missing menu keeps each consumer's own fallback.
  assert.match(css, /html \{\s*--app-nav-cover: var\(--app-nav-height\);/);
  assert.match(css, /html\[data-primary-nav-hidden\] \{\s*--app-nav-cover: env\(safe-area-inset-top, 0px\);/);
  // With the bot bar open its corner buttons stay, so the toolbar stops below them (TASK-4191).
  assert.match(css, /html\[data-primary-nav-hidden\]:not\(\[data-bot-rail-hidden\]\):not\(\[data-ops-row-shown\]\) \{\s*--app-nav-cover: calc\(env\(safe-area-inset-top, 0px\) \+ 2\.75rem\);/);
  // The ops jobs strip moves up with the folded menu and clears its reopen tabs.
  const banners = readFileSync(new URL("./system/SystemStatusBanners.tsx", import.meta.url), "utf8");
  assert.match(banners, /ROW_TOP = `calc\(var\(--app-nav-cover, var\(--app-nav-height, env\(safe-area-inset-top, 0px\)\)\) \+ max\(0px, var\(--app-secondary-nav-height, 0px\)/);
  // In a split the folded menu sits over the chat pane; the strip stays in the route pane.
  assert.match(banners, /left: "calc\(var\(--workspace-route-pane-left, 0px\) \+ var\(--app-nav-tab-left, 0px\)\)"/);
  // The strip and dashboard pages stay left of an open bot rail (TASK-3752).
  assert.match(banners, /right: "calc\(var\(--app-bot-row-clear, 0px\) \+ var\(--app-nav-tab-right, 0px\)\)"/);
  assert.match(readFileSync(new URL("../routes.tsx", import.meta.url), "utf8"), /paddingRight: "var\(--app-bot-rail-width, 0px\)"/);
  const toolbar = readFileSync(new URL("./AvatarToolbar.tsx", import.meta.url), "utf8");
  assert.match(toolbar, /paddingTop: "calc\(var\(--app-nav-cover, var\(--app-nav-height, 56px\)\)/);
  assert.match(toolbar, /paddingLeft: "calc\(0\.75rem \+ var\(--app-nav-tab-left, 0px\)\)"/);
  assert.match(toolbar, /paddingRight: "calc\(0\.75rem \+ var\(--app-nav-tab-right, 0px\)\)"/);
});

test("every page sized from the menus also counts the folded ops strip, which has height only while it shows (TASK-3752)", () => {
  assert.match(css, /html \{\s*--ops-row-size: 36px;\s*--ops-row-height: 0px;\s*--ops-strip-offset: var\(--ops-row-height\);\s*--ops-chat-top-room: var\(--ops-row-size\);/);
  assert.match(css, /html\[data-ops-row-shown\] \{\s*--ops-row-height: var\(--ops-row-size\);/);
  assert.match(css, /html\[data-ops-row-off\],\s*html\[data-desktop-avatar\] \{\s*--ops-row-height: 0px;\s*--ops-chat-top-room: 0px;/);
  // Chat's room is constant: the strip lies over the transcript without moving it.
  const messages = readFileSync(new URL("./chat/MessageList.tsx", import.meta.url), "utf8");
  assert.match(messages, /paddingTop: 'calc\([^']* \+ var\(--ops-chat-top-room, 0px\) \+ /);
  assert.doesNotMatch(messages, /--ops-row-height|--ops-strip-offset/);
  for (const path of [
    "../routes.tsx", "./(app)/(dashboard)/repos/pageScroll.ts",
    "./(app)/(dashboard)/repos/scope/ScopedChangesPage.tsx", "./(app)/(dashboard)/tasks/board/page.tsx",
    "./(app)/(dashboard)/tasks/page.tsx", "./(app)/(dashboard)/tools/turn-logs/page.tsx", "./(app)/(dashboard)/tools/chat/page.tsx",
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    // Every line that subtracts or adds the menu bar's height counts the strip too, with its restart and freeze rows.
    for (const line of source.split("\n").filter((l) => /calc\(.*--app-nav-height/.test(l))) {
      assert.match(line, /--ops-strip-offset/, `${path}: ${line.trim()}`);
    }
  }
});
