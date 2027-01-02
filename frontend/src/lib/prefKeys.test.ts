/**
 * TASK-3978 guardrail: a saved user setting is listed in prefKeys.ts and read
 * through one helper, so its key and where it is kept are decided once.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { ACCOUNT_PREF_KEYS, DEVICE_PREF_KEYS, DEVICE_STORE_KEYS } from "./prefKeys";

const frontendRoot = fileURLToPath(new URL("../..", import.meta.url));
const KEY_LIST = "src/lib/prefKeys.ts";
const accountKeys = Object.values(ACCOUNT_PREF_KEYS) as string[];
const allKeys = [...accountKeys, ...Object.values(DEVICE_PREF_KEYS), ...Object.values(DEVICE_STORE_KEYS)] as string[];
const DASHBOARD = "src/app/(app)/(dashboard)";

/** Files that use browser storage themselves, and why they are not a listed setting. */
const DIRECT_STORAGE: Record<string, string> = {
  "src/lib/devicePreference.ts": "the helper itself",
  // One-time moves of values older versions kept in the browser
  "src/app/AppPreferencesSync.tsx": "moves the old bot and voice choice to the account",
  "src/app/avatar/clipReview/ClipReview.tsx": "moves the old clip bar switch to the account",
  "src/app/voiceCallControls.ts": "reads the old call volume",
  "src/app/chat/callSettings.tsx": "moves the old call volume to the account",
  "src/lib/deviceFullscreen.tsx": "forgets a switch that no longer exists",
  "src/lib/legacyPreferenceOwner.ts": "records which account old browser values belong to",
  // Copies of data the server owns
  [`${DASHBOARD}/tools/_components/quotaSnapshotCache.ts`]: "cache of provider usage",
  "src/lib/navigation/client.ts": "cache of the menu",
  "src/lib/lastKnown.ts": "what a page showed last time, for a first paint",
  [`${DASHBOARD}/tasks/useTaskViewPrefs.ts`]: "per-user copy of an account setting, for a first paint",
  [`${DASHBOARD}/tasks/TasksViewContext.tsx`]: "finds the storage for old task view values",
  [`${DASHBOARD}/tasks/board/BoardViewControls.tsx`]: "per-user copy of an account setting, for a first paint",
  // One value per bot, model or pane, not one setting
  [`${DASHBOARD}/tools/bots/_lib/revisions.ts`]: "undo history per bot",
  "src/app/avatar/styleLocks.ts": "locks per avatar model",
  "src/app/avatar/rememberedView.ts": "camera per avatar model",
  "src/app/avatar/creature/motionSelector.ts": "recently played clips per avatar",
  "src/app/chat/reasoning/floatingReasoningGeometry.ts": "window position per bot",
  "src/app/chat/queuedEdit.ts": "a queued message open for editing",
  "src/app/chat/useChatUiStore.ts": "unsent drafts and open panes",
  "src/app/chat/savedAttachments.ts": "unsent attachments still to be removed",
  "src/app/chat/sideChat/sideChatStore.ts": "open side chats",
  "src/lib/useUndoStep.ts": "undo state",
  "src/app/tools/useProviderExpansion.ts": "open provider groups; the reader takes the storage as an argument",
  // Who is using this browser, and setup before there is an account
  "src/lib/selectedUser.ts": "the selected user, which decides whose settings load",
  "src/app/setup/page.tsx": "setup progress",
  "src/app/setup/wizardStorage.ts": "setup progress",
  "src/app/setup/useFirstBotDraft.ts": "setup progress",
  "src/app/setup/companion.ts": "setup progress",
  "src/app/setup/useSetupLineup.ts": "setup progress",
  "src/app/setup/useSetupSteps.ts": "setup progress",
  "src/lib/notifications/webPush.ts": "the push address Apple gave this phone",
  // Diagnostics
  "src/app/ClientConsoleBoot.tsx": "key diagnostics flag",
  "src/app/chat/keyDiagnostics.ts": "key diagnostics flag",
  "src/lib/clientConsoleLog.ts": "log forwarding flag",
  "src/app/avatar/loadGuard.ts": "remembers an avatar that crashed the page",
};

/** Listed keys that appear elsewhere as something other than a saved setting. */
const OTHER_MEANING: Record<string, string[]> = {
  "minimum-text-size": [`${DASHBOARD}/tools/settings/appearance/page.tsx`], // the control's id
};

const isTestOrFixture = (name: string) => /\.test\.m?tsx?$/.test(name) || /\.(browser|mounted\.dom)\.tsx?$/.test(name);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    // src/lib/testing holds the tests' own helpers, such as their fake browser.
    if (entry.isDirectory()) return ["node_modules", "testing"].includes(entry.name) ? [] : sources(path);
    return /\.m?tsx?$/.test(entry.name) && !entry.name.endsWith(".generated.ts") && !isTestOrFixture(entry.name) ? [path] : [];
  });
}

interface Findings { repeatedKeys: string[]; storage: boolean; unlistedKeys: string[]; unlistedStore: boolean }

function inspect(file: string, text: string): Findings {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Findings = { repeatedKeys: [], storage: false, unlistedKeys: [], unlistedStore: false };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && (node.moduleSpecifier as ts.StringLiteral).text === "zustand/middleware"
      && /\bpersist\b/.test(node.importClause?.getText(source) ?? "") && !/\bname: DEVICE_STORE_KEYS\./.test(text)) found.unlistedStore = true;
    if (ts.isStringLiteralLike(node) && allKeys.includes(node.text)) found.repeatedKeys.push(node.text);
    if (ts.isIdentifier(node) && node.text === "localStorage") found.storage = true;
    if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      const callee = node.expression.getText(source);
      if (/^(usePreference|(prefs|preferences)\.(get|set|remove|setEntry|initialize))$/.test(callee)) {
        found.unlistedKeys.push(node.arguments[0].text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const files = ["src", "server"].flatMap((root) => sources(join(frontendRoot, root))).map((path) => {
  const file = relative(frontendRoot, path);
  return { file, ...inspect(file, readFileSync(path, "utf8")) };
});

test("the scan sees repeated keys, direct storage and inline account keys", () => {
  const found = inspect("sample.tsx", `
    // localStorage in a comment is fine
    const [a] = usePreference<boolean>(
      "brand-new-setting",
      true,
    );
    window.localStorage.getItem("debug:chat");
  `);
  assert.deepEqual(found, { repeatedKeys: ["debug:chat"], storage: true, unlistedKeys: ["brand-new-setting"], unlistedStore: false });
  assert.equal(inspect("sample.ts", "// localStorage").storage, false);
  const store = (name: string) => inspect("store.ts", `import { persist } from "zustand/middleware"; persist(init, { name: ${name} });`);
  assert.equal(store(`"my-own-name"`).unlistedStore, true);
  assert.equal(store("DEVICE_STORE_KEYS.studio").unlistedStore, false);
});

test("a store kept in this browser takes its name from the list", () => {
  assert.deepEqual(files.filter((f) => f.unlistedStore && !DIRECT_STORAGE[f.file]).map((f) => f.file), []);
});

test("every saved setting has its own key", () => {
  assert.equal(new Set(allKeys).size, allKeys.length);
});

test("a setting's key is written only in prefKeys.ts", () => {
  const repeated = files.flatMap(({ file, repeatedKeys }) => file === KEY_LIST ? [] :
    repeatedKeys.filter((key) => !OTHER_MEANING[key]?.includes(file)).map((key) => `${file}: ${key}`));
  assert.deepEqual(repeated, []);
});

test("account settings are read by a listed key", () => {
  assert.deepEqual(files.flatMap(({ file, unlistedKeys }) => unlistedKeys.map((key) => `${file}: ${key}`)), []);
});

test("only the listed files use browser storage directly", () => {
  assert.deepEqual(files.filter((f) => f.storage).map((f) => f.file).sort(), Object.keys(DIRECT_STORAGE).sort());
});
