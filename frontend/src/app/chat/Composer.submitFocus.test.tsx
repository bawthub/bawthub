import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import type { ComposerProps } from "./Composer";
import { testChat } from "../appActions/testChat";

const win = new Window({ url: "http://localhost/chat" });
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => { frames.set(++nextFrame, fn); return nextFrame; } },
  cancelAnimationFrame: { configurable: true, value: (id: number) => frames.delete(id) },
});
let setDraft: React.Dispatch<React.SetStateAction<string>>;
let dmOwnsKey = false, slashOwnsKey = false, direct = false, slashActive = false, pending = false;
let directSends = 0, slashSends = 0;
let turnActive = false;
const noop = () => {};
for (const path of ["../BotDropdown", "./ThreadSwitcher", "./ImagePreviewStrip", "./ComposerMenus", "./StatusActionsPopover", "./voice/ChatVoiceEngine", "./ComposerCallButton", "./ComposerStatusWidgets", "./ComposerContextRing", "./ComposerAttachButton", "./ComposerTurnStatus", "./ActiveTurnTimer", "../dictation/ComposerDictationButton", "./directMessage/DirectMessageBar"]) {
  mock.module(path, { defaultExport: () => null });
}
mock.module("./QuickContinuityControls", {
  defaultExport: ({ isMobile }: { isMobile: boolean }) => <button type="button" data-quick-continuity={String(isMobile)} />,
});
let voicePlaying = false, voiceConfigured = false, voiceStops = 0;
mock.module("./voice/voicePlaybackStore", { namedExports: {
  useVoicePlaying: () => voicePlaying, useVoicePlaybackStore: { getState: () => ({}) }, stopVoice: () => { voiceStops++; },
} });
mock.module("@/lib/navigation/useActionShortcutLabel", { namedExports: { useActionShortcutLabel: () => null } });
mock.module("../VoiceCapability", { namedExports: { useVoiceConfigured: () => voiceConfigured } });
mock.module("./useScheduleShortcut", { namedExports: { useScheduleShortcut: () => () => {} } });
mock.module("@/lib/chatUtils", { namedExports: { emojiizeText: (s: string) => s } });
mock.module("./sideChat/sideChatStore", { namedExports: { laneKey: (bot: string) => bot } });
mock.module("./queuedEdit", { namedExports: { useQueuedEdit: () => undefined, queuedEditKey: () => "" } });
mock.module("./useQueuedEditAttachments", { namedExports: { useQueuedEditAttachments: (_edit: unknown, ordinary: unknown) => ordinary } });
mock.module("./useChatUiStore", { namedExports: { useChatDraft: () => { const [draft, setter] = useState("retained draft"); setDraft = setter; return [draft, setter]; } } });
mock.module("./settings/useContinuitySetting", { namedExports: { useContinuitySetting: () => ({}) } });
mock.module("@/lib/useAppStore", { namedExports: { useAppStore: (fn: (s: object) => unknown) => fn({ botBarHidden: false }) } });
mock.module("./useChatStore", { namedExports: { useChatStore: (fn: (s: object) => unknown) => fn({ pendingQuestionsByBot: {} }) } });
mock.module("./turns/useTurnActive", { namedExports: { useTurnActive: () => turnActive } });
mock.module("./turns/stopTurn", { namedExports: { selectBotStopping: () => noop, useStopRequests: () => false } });
mock.module("./useThreadSwitcherControl", { namedExports: { useThreadSwitcherControl: () => ({ open: false, close: noop, show: noop }) } });
mock.module("./threads/useStartPrivateChat", { namedExports: { useComposerPrivateChat: () => noop } });
mock.module("./useTouchComposerResizeFollow", { namedExports: { useTouchComposerResizeFollow: noop } });
mock.module("./stream/useComposerSubmitPending", { namedExports: { useComposerSubmitPending: () => pending } });
mock.module("./useChatPaneActions", { namedExports: { useChatPaneActions: () => ({ actions: testChat(), onFocus: noop }) } });
mock.module("./useComposerSlash", { namedExports: { useComposerSlash: () => ({
  slash: { active: slashActive }, submitRow: slashActive ? { cmd: {} } : undefined,
  handleKeyDown: (e: React.KeyboardEvent) => { if (!slashOwnsKey) return false; e.preventDefault(); return true; },
  runSlashCommand: () => { slashSends++; }, onDraftEdited: noop, reopenMenu: noop, closeMenu: noop,
}) } });
mock.module("./directMessage/useDirectMessage", { namedExports: { useDirectMessage: () => ({
  active: direct, send: () => { directSends++; }, onDraftEdited: noop, reopenMenu: noop, closeMenu: noop,
  handleKeyDown: (e: React.KeyboardEvent) => { if (!dmOwnsKey) return false; e.preventDefault(); return true; },
}) } });
let Composer: typeof import("./Composer").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => { ({ default: Composer } = await import("./Composer")); ({ createRoot } = await import("react-dom/client")); });
const flushFrames = async () => { await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(0); } }); };

async function fixture(touch = true, send: () => void | Promise<void> = noop, hasImages = false) {
  dmOwnsKey = slashOwnsKey = direct = slashActive = pending = turnActive = voicePlaying = voiceConfigured = false; voiceStops = 0; directSends = slashSends = 0; frames.clear();
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); let sends = 0, notifications = 0;
  let aborts = 0;
  const notify = () => { notifications++; };
  win.addEventListener("bawthub:touch-message-submit", notify);
  const props: ComposerProps = {
    selectedBot: "fixture", selectedUser: "fixture-user", botColor: null, isTouchDevice: touch,
    compactComposer: false, showStreamingVoiceButton: false, isLoading: false,
    isLoadingHistory: false, sseStatus: "connected", messages: [], isAgentBot: true,
    injectUserPrefix: false, setInjectUserPrefix: noop,
    chatDebugOn: false, setChatDebugOn: noop, setIsComposerFocused: noop, onComposerFocus: noop, onUserTyping: noop,
    textareaRef: { current: null }, fileInputRef: { current: null }, composerActionsRef: { current: null }, statusPopupRef: { current: null },
    imageAttach: { images: [], hasImages, addFiles: noop, removeImage: noop, handlePaste: noop, handleFileSelect: noop } as unknown as ComposerProps["imageAttach"],
    composerActionsOpen: false, setComposerActionsOpen: noop, handleSend: () => { sends++; return send(); }, submitMode: "send",
    onNewThread: noop, handleAbortAgent: () => { aborts++; }, loadRecentHistory: async () => {}, openSystemPromptEditor: noop,
    openPersonaSwitcher: noop, hasActivePersona: false,
  };
  // Composer is memoized: changing mocked hook state alone cannot invalidate
  // identical props. Vary an unrelated mocked-widget prop for fixture updates.
  const render = async () => { props.chatDebugOn = !props.chatDebugOn; await act(async () => root.render(<Composer {...props} />)); };
  await render();
  const input = host.querySelector("textarea")!;
  await act(async () => input.focus()); await flushFrames();
  return { host, input, props, render,
    sends: () => sends, notifications: () => notifications, aborts: () => aborts,
    async key(options: ConstructorParameters<typeof win.KeyboardEvent>[1] = {}) { const e = new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options }); await act(async () => input.dispatchEvent(e as unknown as Event)); await flushFrames(); return e; },
    async button() { await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click()); await flushFrames(); },
    async dispose() { await act(async () => root.unmount()); host.remove(); frames.clear(); win.removeEventListener("bawthub:touch-message-submit", notify); },
  };
}

for (const touch of [true, false]) {
  test(`${touch ? "coarse-pointer" : "desktop"} Enter preserves existing blur policy after optimistic draft clearing`, async () => {
    const f = await fixture(touch, () => setDraft(""));
    try { await f.key(); assert.equal(f.sends(), 1); assert.equal(document.activeElement === f.input, !touch); assert.equal(f.input.value, ""); assert.equal(f.notifications(), touch ? 1 : 0); }
    finally { await f.dispose(); }
  });
}
test("touch pointer Send retains notification and scheduled blur", async () => {
  const f = await fixture();
  try { await f.button(); assert.equal(f.sends(), 1); assert.notEqual(document.activeElement, f.input); assert.equal(f.notifications(), 1); }
  finally { await f.dispose(); }
});
test("desktop button does not schedule touch blur", async () => {
  const f = await fixture(false);
  try { await f.button(); assert.equal(f.sends(), 1); assert.ok(document.activeElement ===f.input); assert.equal(f.notifications(), 0); }
  finally { await f.dispose(); }
});
for (const options of [{ shiftKey: true }]) {
  test(`newline/composition event does not send: ${JSON.stringify(options)}`, async () => {
    const f = await fixture(); try { await f.key(options); assert.equal(f.sends(), 0); assert.equal(f.input.value, "retained draft"); assert.ok(document.activeElement ===f.input); } finally { await f.dispose(); }
  });
}
test("sender validation refusal keeps draft and existing touch blur without inventing success", async () => {
  const f = await fixture(true, noop);
  try { await f.key(); assert.equal(f.sends(), 1); assert.equal(f.input.value, "retained draft"); assert.notEqual(document.activeElement, f.input); assert.equal(f.notifications(), 1); } finally { await f.dispose(); }
});
test("delayed sender failure does not steal focus back or clear an unsent draft", async () => {
  let finish!: () => void;
  const f = await fixture(true, () => new Promise<void>(resolve => { finish = resolve; }));
  try { await f.key(); const other = document.createElement("button"); f.host.append(other); other.focus(); await act(async () => finish()); await flushFrames(); assert.ok(document.activeElement ===other); assert.equal(f.input.value, "retained draft"); assert.equal(f.sends(), 1); } finally { await f.dispose(); }
});
for (const owner of ["dm", "slash"]) {
  test(`${owner} key owner still handles Enter before ordinary send`, async () => {
    const f = await fixture(); if (owner === "dm") dmOwnsKey = true; else slashOwnsKey = true;
    try { await f.key(); assert.equal(f.sends(), 0); assert.equal(f.notifications(), 0); assert.ok(document.activeElement ===f.input); } finally { await f.dispose(); }
  });
  test(`${owner} button early-return remains unchanged`, async () => {
    const f = await fixture(); if (owner === "dm") direct = true; else slashActive = true; await f.render();
    try { await f.button(); assert.equal(f.sends(), 0); assert.equal(owner === "dm" ? directSends : slashSends, 1); assert.equal(f.notifications(), 0); assert.ok(document.activeElement ===f.input); } finally { await f.dispose(); }
  });
}
test("TASK-2462: on desktop with no draft the Send slot shows an unlit, disabled Send, not a gap", async () => {
  const f = await fixture(false); await act(async () => setDraft(""));
  try {
    const slot = f.host.querySelector<HTMLButtonElement>("[data-composer-submit-slot]");
    assert.ok(slot && slot.tagName === "BUTTON", "the slot is a visible button");
    assert.equal(slot.disabled, true); assert.equal(slot.getAttribute("aria-label"), "Send message");
    assert.ok(slot.querySelector("svg"), "it carries the Send icon");
    slot.click(); assert.equal(f.sends(), 0);
  } finally { await f.dispose(); }
});

for (const touch of [true, false]) {
  test(`TASK-3130: ${touch ? "touch" : "desktop"} continuity and slash stay put while typing`, async () => {
    const f = await fixture(touch);
    try {
      const check = () => {
        const controls = f.host.querySelectorAll("[data-quick-continuity]");
        assert.equal(controls.length, 1);
        assert.equal(controls[0].getAttribute("data-quick-continuity"), String(touch));
        assert.ok(f.input.compareDocumentPosition(controls[0]) & 4, "continuity sits in the row below the draft");
        assert.equal(Boolean(f.host.querySelector('[aria-label="Slash commands"]')), !touch);
      };
      check();
      await act(async () => setDraft(""));
      check();
    } finally { await f.dispose(); }
  });
}

test("TASK-3130: on a phone with no draft Send keeps its slot, dim and disabled", async () => {
  const f = await fixture(true); await act(async () => setDraft(""));
  try {
    const slot = f.host.querySelector<HTMLButtonElement>("[data-composer-submit-slot]");
    assert.ok(slot, "Send slot stays");
    assert.equal(slot.disabled, true);
  } finally { await f.dispose(); }
});

test("TASK-3213: Send ends the text line; the other controls are in the row below", async () => {
  const f = await fixture(true);
  try {
    const textRow = f.host.querySelector("[data-composer-text-row]")!;
    const controls = f.host.querySelector("[data-composer-controls]")!;
    assert.ok(textRow.contains(f.input));
    assert.ok(textRow.compareDocumentPosition(controls) & 4, "controls follow the text");
    assert.equal(controls.querySelector("button")?.getAttribute("aria-label"), "New chat", "New chat is first in the row, away from Call");
    assert.ok(controls.querySelector("[data-quick-continuity]"), "continuity stays while typing");
    assert.ok(textRow.querySelector("[data-composer-submit-slot], [aria-label='Send message']"), "Send is on the text line");
    assert.ok(!controls.querySelector("[aria-label='Send message']"), "Send is not in the controls row");
  } finally { await f.dispose(); }
});

test("TASK-2490: on a phone with only an attachment Send stays available", async () => {
  const f = await fixture(true, noop, true); await act(async () => setDraft(""));
  try {
    const send = f.host.querySelector<HTMLButtonElement>('[aria-label="Send message"]');
    assert.ok(send, "Send renders for an attachment-only message");
    assert.equal(send.disabled, false);
  } finally { await f.dispose(); }
});
for (const [label, draft, images] of [["typed text", "draft", false], ["only an attachment", "", true]] as const) {
  test(`TASK-3130: on a phone during a turn, drafting ${label} keeps Stop in place`, async () => {
    const f = await fixture(true, noop, images);
    try {
      turnActive = true; await act(async () => setDraft("")); await f.render();
      assert.ok(f.host.querySelector('[aria-label="Stop turn"]'), "empty draft shows Stop");
      await act(async () => setDraft(draft)); await f.render();
      assert.ok(f.host.querySelector('[aria-label="Stop turn"]'), "drafting keeps Stop");
    } finally { await f.dispose(); }
  });
}

test("TASK-2499: desktop keeps Stop during a turn while drafting", async () => {
  const f = await fixture(false);
  try {
    turnActive = true; await act(async () => setDraft("draft")); await f.render();
    assert.ok(f.host.querySelector('[aria-label="Stop turn"]'), "desktop Stop stays");
  } finally { await f.dispose(); }
});

test("existing pending Send action remains disabled", async () => {
  const f = await fixture(); pending = true; await f.render();
  try { const button = f.host.querySelector<HTMLButtonElement>('[aria-label="Sending message"]')!; assert.equal(button.disabled, true); button.click(); assert.equal(f.sends(), 0); } finally { await f.dispose(); }
});

async function audioFixture() {
  const f = await fixture(false);
  voiceConfigured = true; f.props.showStreamingVoiceButton = true;
  return f;
}

test("TASK-3169: Stop audio shows mid-turn beside Stop turn, and only stops audio", async () => {
  let clock = 1_000_000;
  const now = mock.method(performance, "now", () => clock);
  const f = await audioFixture();
  try {
    turnActive = true; voicePlaying = true; await f.render();
    clock += 10_000;
    const turn = f.host.querySelector<HTMLButtonElement>('[aria-label="Stop turn"]')!;
    const audio = f.host.querySelector<HTMLButtonElement>('[aria-label="Stop audio"]')!;
    assert.ok(turn && audio, "both buttons show mid-turn");
    assert.ok(turn.nextElementSibling === audio, "Stop audio sits right after Stop turn");
    await act(async () => audio.click());
    assert.equal(voiceStops, 1);
    assert.equal(f.aborts(), 0, "Stop audio never aborts the turn");
  } finally { await f.dispose(); now.mock.restore(); }
});

test("TASK-3169 fix: a tap on Stop audio just after it appears or the row relayouts is dropped", async () => {
  let clock = 1_000_000;
  const now = mock.method(performance, "now", () => clock);
  const f = await audioFixture();
  try {
    turnActive = true; voicePlaying = true; await f.render();
    const audio = () => f.host.querySelector<HTMLButtonElement>('[aria-label="Stop audio"]')!;
    clock += 300;
    await act(async () => audio().click());
    assert.equal(voiceStops, 0, "a tap right after Stop audio appeared does not stop the reply");
    clock += 10_000;
    await act(async () => { window.dispatchEvent(new win.Event("resize") as unknown as Event); });
    clock += 300;
    await act(async () => audio().click());
    assert.equal(voiceStops, 0, "a tap right after a relayout does not stop the reply");
    clock += 1_500;
    await act(async () => audio().click());
    assert.equal(voiceStops, 1, "a deliberate press once it sat still stops audio");
  } finally { await f.dispose(); now.mock.restore(); }
});

test("TASK-3169: Stop audio shows with no turn; no Stop turn then", async () => {
  const f = await audioFixture();
  try {
    voicePlaying = true; await f.render();
    assert.ok(f.host.querySelector('[aria-label="Stop audio"]'));
    assert.ok(f.host.querySelector('[aria-label="Stop turn"]') === null);
    voicePlaying = false; await f.render();
    assert.ok(f.host.querySelector('[aria-label="Stop audio"]') === null);
  } finally { await f.dispose(); }
});

test("TASK-3169: Stop turn only aborts; it never stops audio", async () => {
  let clock = 1_000_000;
  const now = mock.method(performance, "now", () => clock);
  const f = await audioFixture();
  try {
    turnActive = true; voicePlaying = true; await f.render();
    clock += 10_000;
    await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="Stop turn"]')!.click());
    assert.equal(f.aborts(), 1);
    assert.equal(voiceStops, 0, "Stop turn leaves audio playing");
  } finally { await f.dispose(); now.mock.restore(); }
});

test("TASK-3186: Stop turn never stacks as turns start and end while audio plays", async () => {
  const f = await audioFixture();
  try {
    voicePlaying = true; await f.render();
    for (let i = 0; i < 3; i++) {
      turnActive = true; await f.render();
      assert.equal(f.host.querySelectorAll('[aria-label="Stop turn"]').length, 1, `turn ${i}: one Stop turn`);
      assert.equal(f.host.querySelectorAll('[aria-label="Stop audio"]').length, 1, `turn ${i}: one Stop audio`);
      turnActive = false; await f.render();
      assert.equal(f.host.querySelectorAll('[aria-label="Stop turn"]').length, 0, `turn ${i} ended: no Stop turn`);
    }
  } finally { await f.dispose(); }
});
