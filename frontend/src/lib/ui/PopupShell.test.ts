import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../../app/", import.meta.url));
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
  "tools/ModelCatalogFields.tsx",
  "chat/QuickSystemPromptEditor.tsx",
  "botForm/PromptFullscreenModal.tsx",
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
  "chat/voice/ChatVoiceSection.tsx",
  "(app)/FeedbackDialog.tsx",
  "../lib/ui/ConfirmDialog.tsx",
  "(app)/(dashboard)/tools/media/MediaDialog.tsx",
  "_components/DispatchNoteDialog.tsx",
  "tasks/link/LinkToTaskModal.tsx",
  "botForm/EmojiPickerPopup.tsx",
  "(app)/(dashboard)/tools/campus/CampusMapFrame.tsx",
  "chat/agentDock/SubagentModal.tsx",
  "chat/WorkingMemoryDialog.tsx",
  "chat/changedFiles/CommitPreviewDialog.tsx",
  "chat/quickReply/QuickBotChat.tsx",
];

// This is an exhaustive, shrinking inventory, not a blanket exemption. A new
// viewport overlay fails until its actual behavior is classified. Follow-up
// tasks own the legacy content editors that need prerequisite refactors.
const otherViewportSurfaces: Record<string, string> = {
  "(app)/(dashboard)/studio/_components/MediaLightbox.tsx": "Image lightbox, not a content popup",
  "(app)/(dashboard)/tasks/_components/TaskFocusList.tsx": "Compact focus-order picker",
  "(app)/(dashboard)/tasks/board/BoardDrawer.tsx": "Phone-only full-screen Backlog browsing sheet, not a content popup; shared ViewportOverlay portals to body",
  "chat/reasoning/ReasoningPane.tsx": "Phone-only full-height reasoning reading sheet, not a content popup",
  "DebugLogPanel.tsx": "Specialized log viewer already full-height on phones",
  "UserGate.tsx": "Full-page user gate, not an overlay popup",
  "auth/SignInScreens.tsx": "Full-page authentication, not a popup",
  "chat/CallMenu.tsx": "Anchored call options menu; shared ViewportOverlay owns Escape, backdrop and focus return",
  "chat/ComposerMenuSections.tsx": "Anchored status actions (touch sheet moved from StatusActionsPopover)",
  "chat/QuestionPicker.tsx": "Full-screen question picker, not a content popup; shared ViewportOverlay portals to body",
  "chat/PageHandoffCard.tsx": "A site's page, live and full screen to answer its human check, not a content popup; shared ViewportOverlay portals to body",
  "chat/FloatingReasoningOverlay.tsx": "Floating read-only reasoning layer",
  "chat/ImageLightbox.tsx": "Image lightbox, not a content popup",
  "chat/browse/BrowseViewer.tsx": "A browser session's newest picture, full screen with zoom, not a content popup; shared ViewportOverlay portals to body",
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
});

test("task detail stays below the diff viewer it opens", () => {
  assert.match(readApp("diffs/DiffDocumentModal.tsx"), /<DiffOverlay\b/, "the diff uses the shared viewport layer");
  assert.match(readApp("diffs/FullFileModal.tsx"), /<DiffOverlay\b/, "full files use the same viewport layer");
  // One layer for both: whichever opened last is on top.
  assert.match(readApp("diffs/DiffOverlay.tsx"), /fixed inset-0 z-popup/);
  assert.doesNotMatch(readApp(contentPopups[0]), /layer="page"/);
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

// TASK-4312: iOS scrolls an overflow-hidden frame to reach a field, and it stayed
// scrolled when the phone was turned back: no title, and buttons above a gap.
test("a popup's frame cannot be scrolled, only what is inside it", () => {
  const shell = readFileSync(fileURLToPath(new URL("./PopupShell.tsx", import.meta.url)), "utf8");
  const frame = shell.match(/`relative flex[^`]*/)?.[0] ?? "";
  assert.match(frame, /\boverflow-clip\b/);
  assert.doesNotMatch(frame, /\boverflow-hidden\b/);
});
