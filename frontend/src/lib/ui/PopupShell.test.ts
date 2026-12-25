import { strict as assert } from "node:assert";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../../app/", import.meta.url));
const lib = fileURLToPath(new URL("./", import.meta.url));
const readApp = (path: string) => readFileSync(join(app, path), "utf8");
const viewportOverlay = /\bfixed\s+inset-0\b/;

// Every named content popup plus other migrated content surfaces uses the same
// shell. A future popup must join this set rather than hand-roll geometry.
const contentPopups = [
  "(app)/(dashboard)/tasks/_components/TaskModal.tsx",
  "(app)/(dashboard)/tasks/_components/TaskCreateDialog.tsx",
  "(app)/(dashboard)/repos/AddRepoDialog.tsx",
  "(app)/(dashboard)/tasks/projects/ProjectCreateDialog.tsx",
  "(app)/(dashboard)/tasks/projects/ProjectDetailsDrawer.tsx",
  "tools/ModelCatalogAdmin.tsx",
  "chat/QuickSystemPromptEditor.tsx",
  "(app)/(dashboard)/tools/bots/_components/PromptFullscreenModal.tsx",
  "(app)/(dashboard)/tools/bots/_components/BotPurgePreviewDialog.tsx",
  "(app)/(dashboard)/tools/prompts/_components/PromptModal.tsx",
  "(app)/(dashboard)/tools/raw/RawResultFullscreenModal.tsx",
  "(app)/(dashboard)/tools/settings/context/_components/SeedPreviewModal.tsx",
  "chat/ToolCallFullscreenModal.tsx",
  "chat/ToolResultInspector.tsx",
  "chat/GlobalApprovalModal.tsx",
  "chat/BotColorPicker.tsx",
  "chat/PersonaSwitcher.tsx",
  "chat/ThreadSwitcher.tsx",
  "chat/threads/SessionDetailsDialog.tsx",
  "(app)/(dashboard)/tools/profile/ProfileAvatarEditor.tsx",
  "(app)/(dashboard)/tools/bots/_components/EffectiveConfigDrawer.tsx",
  "(app)/(dashboard)/tools/schedules/ScheduleOverlay.tsx",
  "(app)/(dashboard)/tools/approvals/page.tsx",
  "chat/voice/ChatVoiceSection.tsx",
  "(app)/FeedbackDialog.tsx",
  "(app)/(dashboard)/tools/settings/_components/ConfirmDialog.tsx",
  "(app)/(dashboard)/tools/media/MediaDialog.tsx",
  "_components/DispatchNoteDialog.tsx",
  "tasks/link/LinkToTaskModal.tsx",
  "setup/BotIdentityFields.tsx",
  "(app)/(dashboard)/tools/campus/CampusMapFrame.tsx",
  "chat/agentDock/SubagentModal.tsx",
  "chat/WorkingMemoryDialog.tsx",
  "chat/changedFiles/CommitPreviewDialog.tsx",
];

// This is an exhaustive, shrinking inventory, not a blanket exemption. A new
// viewport overlay fails until its actual behavior is classified. Follow-up
// tasks own the legacy content editors that need prerequisite refactors.
const otherViewportSurfaces: Record<string, string> = {
  "(app)/(dashboard)/studio/_components/MediaLightbox.tsx": "Image lightbox, not a content popup",
  "(app)/(dashboard)/tasks/_components/TaskFocusList.tsx": "Compact focus-order picker",
  "(app)/(dashboard)/tasks/board/BoardDrawer.tsx": "Phone-only full-screen Backlog browsing sheet, not a content popup; shared ViewportOverlay portals to body",
  "AnchoredPopover.tsx": "Anchored non-modal popover",
  "chat/reasoning/ReasoningPane.tsx": "Phone-only full-height reasoning reading sheet, not a content popup",
  "DebugLogPanel.tsx": "Specialized log viewer already full-height on phones",
  "UserGate.tsx": "Full-page user gate, not an overlay popup",
  "auth/SignInScreens.tsx": "Full-page authentication, not a popup",
  "chat/CallMenu.tsx": "Anchored call options menu; shared ViewportOverlay owns Escape, backdrop and focus return",
  "chat/ComposerMenuSections.tsx": "Anchored status actions (touch sheet moved from StatusActionsPopover)",
  "chat/QuestionPicker.tsx": "Full-screen question picker, not a content popup; shared ViewportOverlay portals to body",
  "chat/FloatingReasoningOverlay.tsx": "Floating read-only reasoning layer",
  "chat/ImageLightbox.tsx": "Image lightbox, not a content popup",
  "chat/threads/sessionResetDetails.browser.tsx": "Test-only browser fixture",
  "diffs/DiffOverlay.tsx": "Shared specialized diff/full-file shell: full-height phone document with orientation-aware layout and focus trap",
  "spotlight/SearchField.tsx": "Global search palette's shared frame, not a content popup",
};

function* files(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (entry.name.endsWith(".tsx")) yield path;
  }
}

test("content popups use the shared shell instead of local viewport chrome", () => {
  for (const path of contentPopups) {
    const source = readApp(path);
    assert.match(source, /\bPopupShell\b/, path);
    assert.doesNotMatch(source, viewportOverlay, path);
  }
  const source = readFileSync(join(lib, "PopupShell.tsx"), "utf8");
  assert.match(source, /presentation = "content"/);
  assert.match(source, /content:.*w-max/);
  assert.match(source, /max-w-full/);
  assert.match(source, /<ViewportOverlay\b/);
  assert.match(source, /safe-area-inset-top/);
  assert.match(source, /role="dialog"/);
  assert.match(source, /trapFocus/);
  assert.match(readApp(contentPopups[0]), /presentation="workspace"/, "task popup keeps its work surface");
});

test("shared Profile owns the avatar sheet without restoring the legacy pickers", () => {
  const profile = "(app)/(dashboard)/tools/profile/";
  const avatar = readApp(`${profile}ProfileAvatarEditor.tsx`);
  const editor = readApp(`${profile}ProfileEditor.tsx`);
  assert.match(avatar, /<PopupShell\b[\s\S]*?presentation="sheet"\s+keyboardViewport>/);
  assert.match(editor, /<ProfileAvatarEditor\b[\s\S]*?onChange=\{\(next\) => set\("avatar", next\)\}/);
  for (const name of ["ProfileIdentityCard", "ProfileSubjectPicker"]) {
    assert.equal(existsSync(join(app, `${profile}${name}.tsx`)), false, `${name} was retired`);
  }
});

test("anchored popups can find either real split pane, including on Users", () => {
  const split = readApp("chat/WorkspaceSplitLayout.tsx");
  assert.match(readApp("chat/workspaceRoutes.ts"), /DASHBOARD_ROUTES = \[[^\]]*"\/users"/);
  assert.match(readApp("chat/workspaceChatPane.ts"), /supportsWorkspaceSplit\(/);
  assert.match(split, /useWorkspaceChatPane\(pathname\)/);
  assert.match(split, /data-workspace-pane=\{workspaceSplit \? "chat" : undefined\}[\s\S]*?className=\{`\$\{workspaceSplit \? "workspace-chat-pane"/);
  assert.match(split, /data-workspace-pane=\{workspaceSplit \? "route" : undefined\}[\s\S]*?className=\{`\$\{workspaceSplit \? "workspace-route-pane"/);
  assert.match(readApp("AnchoredPopover.tsx"), /anchor\.closest\("\[data-workspace-pane\]"\)\?\.getBoundingClientRect\(\)/);
});

test("readable text wraps without capping intrinsic collections; workspaces keep a stable width", () => {
  const shell = readFileSync(join(lib, "PopupShell.tsx"), "utf8");
  const confirm = readApp("(app)/(dashboard)/tools/settings/_components/ConfirmDialog.tsx");
  assert.match(shell, /:is\(p,\[data-popup-prose\]\)\]:\[max-inline-size:65ch\]/);
  assert.match(shell, /content:.*READING_FLOW/);
  assert.match(shell, /sheet:.*READING_FLOW/);
  assert.match(shell, /workspace:.*h-full w-full.*sm:max-w-5xl/);
  assert.match(confirm, /<div data-popup-prose="">\{description\}<\/div>/);
  assert.doesNotMatch(readApp("chat/voice/VoicePickerPanel.tsx"), /data-popup-prose/, "do not measure the catalog as prose");
});

test("project details keeps its desktop slide-over on the shared shell", () => {
  const drawer = readApp("(app)/(dashboard)/tasks/projects/ProjectDetailsDrawer.tsx");
  assert.match(drawer, /presentation="drawer"/);
  assert.match(drawer, /panelStyle=/, "drag-resized width applies to the panel");
  assert.match(drawer, /cursor-col-resize/);
  const page = readApp("(app)/(dashboard)/tasks/projects/page.tsx");
  assert.match(page, /<ProjectDetailsDrawer\b/);
  assert.match(page, /<ProjectCreateDialog\b/);
  assert.doesNotMatch(page, /createPortal\(|<ViewportOverlay\b/, "the page no longer hand-rolls modal overlays");
  assert.match(page, /<PopupPortal>/, "the pointer-positioned Quick Send menu escapes the pane");
  const shell = readFileSync(join(lib, "PopupShell.tsx"), "utf8");
  assert.match(shell, /sm:justify-end/, "right placement docks to the right edge on desktop");
});

test("model settings keeps its desktop drawer on the shared shell", () => {
  const source = readApp("tools/ModelCatalogAdmin.tsx");
  assert.match(source, /<PopupShell label="Model settings"[^>]*presentation="drawer"/);
  assert.match(source, /closeDisabled=\{saving\}/, "no close while a save is in flight");
  assert.match(source, /min-h-0 flex-1 overflow-y-auto/, "the form scrolls inside the shell");
});

test("chat prompt editor keeps its refine, saving and full-screen guards on the shared shell", () => {
  const source = readApp("chat/QuickSystemPromptEditor.tsx");
  assert.match(source, /closeDisabled=\{savingMode !== null\}/, "no close while a save is in flight");
  assert.match(source, /escapeGuard=\{escapeGuard\}/, "Escape discards a refine proposal before closing");
  assert.match(source, /presentation=\{fullscreen \? "fullscreen" : "content"\}/, "the full-screen toggle drives desktop geometry");
  assert.doesNotMatch(source, /createPortal|addEventListener\("keydown"/, "no hand-rolled portal or Escape listener");
});

test("task close sits in content without a chrome bar, including loading/error states", () => {
  const source = readApp(contentPopups[0]);
  assert.doesNotMatch(source, /data-popup-header|<header/);
  const close = source.indexOf('aria-label="Close task"');
  assert.ok(close > source.indexOf("relative min-h-0 flex-1 overflow-y-auto"));
  assert.ok(close < source.indexOf("{isLoading ? ("));
  assert.match(source, /absolute right-3 top-2/);
  assert.match(source, /h-11 w-11/);
  assert.match(source, /title="Close \(Esc\)"/);
  assert.match(source, /focus-visible:ring-2/);
});

test("task detail stays below the diff viewer it opens", () => {
  const taskLayer = readApp(contentPopups[0]).match(/zClassName="z-\[(\d+)\]"/);
  assert.match(readApp("diffs/DiffDocumentModal.tsx"), /<DiffOverlay\b/, "the diff uses the shared viewport layer");
  assert.match(readApp("diffs/FullFileModal.tsx"), /<DiffOverlay\b/, "full files use the same viewport layer");
  const documentDiffLayer = readApp("diffs/DiffOverlay.tsx").match(/fixed inset-0 z-\[(\d+)\]/);
  assert.ok(taskLayer && documentDiffLayer, "both viewport layers have explicit z-indexes");
  assert.ok(Number(taskLayer[1]) < Number(documentDiffLayer[1]), "document diff must cover task detail");
});

test("new inline fixed viewport overlays require classification", () => {
  const seen = new Set<string>();
  for (const file of files(app)) {
    const path = relative(app, file).replaceAll("\\", "/");
    if (!viewportOverlay.test(readFileSync(file, "utf8"))) continue;
    assert.ok(otherViewportSurfaces[path], `new inline overlay: ${path}; use PopupShell or document a non-popup exception`);
    seen.add(path);
  }
  assert.deepEqual([...seen].sort(), Object.keys(otherViewportSurfaces).sort(), "remove stale exceptions when an overlay migrates");
});
