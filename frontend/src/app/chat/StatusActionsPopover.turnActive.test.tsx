import assert from "node:assert/strict";
import test, { after, before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { StatusActionsPopoverProps } from "./StatusActionsPopover";

// TASK-2686: the composer "+" must follow the same "turn running" as Stop
// (useTurnActive), not only the local stream flags, which drop between tool
// calls during an agent turn. TASK-2695: the menu button stays neutral during
// a turn (Stop alone shows it); only connection trouble tints it.

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const store: { activeTurnsByBot: Record<string, unknown[]> } = { activeTurnsByBot: {} };
const Null = () => null;
// The menu stays closed in these tests, so its contents render nothing.
for (const path of [
  "./voice/ChatVoiceSection", "./AnchoredChatActionsPanel", "./BubbleSizeControl", "./ReasoningWindowModeControl",
  "./ResponseDividerControl", "./PromptCacheTtlControl", "./ReasoningEffortControl",
]) mock.module(path, { defaultExport: Null });
for (const path of [
  "./ChatModelSelect", "./BotColorPicker", "./ComposerMenuPanels", "./action-tiles/ActionTile",
  "./action-tiles/SortableActionTileGrid", "./ToolCardDisplayControls", "./ComposerMenuSections",
]) {
  mock.module(path, {
    namedExports: {
      ChatModelSelect: Null, BotColorPicker: Null, ChatVoiceColumn: Null, ComposerMenuLayout: Null,
      ComposerMenuStatusHeader: Null, ActionTile: Null, AgentPrefixIcon: Null, DebugIcon: Null, HistoryIcon: Null,
      SummariesIcon: Null, SortableActionTileGrid: Null, ToolCardDisplayControls: Null,
      ComposerActionsSheet: Null, MenuActionRow: Null, MenuDisclosure: Null, MenuGroupHeading: Null, MenuSwitchRow: Null,
      mergeSubsetOrder: (a: string[]) => a,
    },
  });
}
mock.module("./ComposerNewChatButton", { defaultExport: () => <button type="button" data-new-chat="" /> });
mock.module("./WorkingMemoryDialog", { namedExports: { WorkingMemoryDialog: Null, useWorkingMemoryApplies: () => false } });
mock.module("@/lib/preferences", { namedExports: { usePreference: (_k: string, d: unknown) => [d, () => {}] } });
mock.module("./changedFiles/changedFilesVisibility", { namedExports: { useChangedFilesVisible: () => [false, () => {}] } });
mock.module("./action-tiles/useActionTileOrder", { namedExports: { useActionTileOrder: () => ({ orderedVisibleSeq: [], commitVisibleSeq: () => {} }) } });
mock.module("./ComposerMenuCallBar", { namedExports: { ComposerMenuCallBar: Null } });
mock.module("./useScheduleShortcut", { namedExports: { useScheduleShortcut: () => () => {} } });
mock.module("./voice/useSpeakToggle", { namedExports: { useSpeakToggle: () => ({ enabled: false, toggle: () => {} }) } });
mock.module("@/lib/routing", { namedExports: { useRouter: () => ({ push: () => {} }) } });
mock.module("./stream/ChatStreamContext", { namedExports: { useChatStream: () => ({ streams: {}, hydratedStreamingBotIds: new Set() }) } });
mock.module("./turns/busyDiagnostics", { namedExports: { buildBusyDiagnostics: () => ({}) } });
mock.module("./useChatStore", { namedExports: { useChatStore: Object.assign((fn: (s: typeof store) => unknown) => fn(store), { getState: () => store }) } });

let StatusActionsPopover: typeof import("./StatusActionsPopover").default;
let root: import("react-dom/client").Root;
const host = win.document.createElement("div");
win.document.body.appendChild(host);
before(async () => {
  ({ default: StatusActionsPopover } = await import("./StatusActionsPopover"));
  const { createRoot } = await import("react-dom/client");
  root = createRoot(host as unknown as Element);
});
after(() => act(() => root.unmount()));

const noop = () => {};
const props = (local: Partial<StatusActionsPopoverProps>): StatusActionsPopoverProps => ({
  compact: false, sseStatus: "connected", isLoading: false, isStreaming: false, pendingToolCalls: 0,
  composerActionsOpen: false, setComposerActionsOpen: noop, selectedBot: "agentbot", selectedUser: "sample-user",
  botColor: null, chatDebugOn: false, setChatDebugOn: noop, isAgentBot: true, injectUserPrefix: false,
  setInjectUserPrefix: noop, isLoadingHistory: false, onAttachImages: noop, handleSend: noop,
  loadRecentHistory: async () => {}, openSystemPromptEditor: noop, openPersonaSwitcher: noop, hasActivePersona: false,
  openThreadSwitcher: noop, continuity: { flushWrite: async () => {} } as unknown as StatusActionsPopoverProps["continuity"],
  ...local,
});

async function render(local: Partial<StatusActionsPopoverProps>, serverTurn: boolean) {
  store.activeTurnsByBot = serverTurn ? { agentbot: [{ turnId: "t1" }] } : {};
  await act(async () => root.render(<StatusActionsPopover {...props(local)} />));
  const menu = host.querySelector('button[title="Menu & Status"]');
  const cls = menu?.className ?? "";
  return { plus: !!host.querySelector("[data-new-chat]"), menuNeutral: !cls.includes("text-amber") && !cls.includes("text-red") };
}

// TASK-3130: New chat is the composer row's pencil, so the menu never hosts a +.
test("a server-tracked turn with no local stream leaves the menu neutral", async () => {
  assert.deepEqual(await render({}, true), { plus: false, menuNeutral: true });
});

test("between tool calls (local flags off) nothing toggles while the server turn is live", async () => {
  assert.deepEqual(await render({ isStreaming: true, pendingToolCalls: 1 }, true), { plus: false, menuNeutral: true });
  assert.deepEqual(await render({}, true), { plus: false, menuNeutral: true });
  assert.deepEqual(await render({ isStreaming: true }, true), { plus: false, menuNeutral: true });
});

test("after the turn ends the menu stays neutral and still hosts no +", async () => {
  assert.deepEqual(await render({}, false), { plus: false, menuNeutral: true });
});

test("connection trouble still tints the menu (reconnecting amber, disconnected red)", async () => {
  await render({ sseStatus: "reconnecting" }, true);
  assert.ok(host.querySelector('button[title="Menu & Status"]')?.className.includes("text-amber-300"));
  await render({ sseStatus: "disconnected" }, false);
  assert.ok(host.querySelector('button[title="Menu & Status"]')?.className.includes("text-red-400"));
});
