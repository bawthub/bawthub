import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { BrowserRouter } from "react-router-dom";
import { NavigationGuards } from "@/lib/navigationGuard";

mock.module("./feedback/FeedbackList", { defaultExport: () => null });
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => null } });
mock.module("./chat/useChatVoiceControls", { namedExports: { useChatVoiceControls: () => ({ effectiveVoiceId: null }) } });
mock.module("./chat/voice/useSpeakToggle", { namedExports: { useSpeakToggle: () => ({}) } });
mock.module("./avatar/useMotionRecorder", { namedExports: { saveMotionRecordingFromUi: () => {}, SAVE_MOTION_HOTKEY: "" } });

test("the avatar name opens the list and closes it again; a press elsewhere closes it too", async () => {
  Object.assign(globalThis, { ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle.bind(win) });
  const { default: AvatarToolbar } = await import("./AvatarToolbar");
  const preset = { id: "p", name: "Portrait", pos: [0, 0, 0] as [number, number, number], tgt: [0, 0, 0] as [number, number, number] };
  window.history.replaceState({ idx: 0, key: "one", usr: null }, "", "/before");
  window.history.pushState({ idx: 1, key: "two", usr: null }, "", "/avatar");
  const { host } = await mountTest(
    <BrowserRouter><NavigationGuards><AvatarToolbar botLabel="Sample" models={[{ name: "One", path: "/one.vrm", hasPhoto: false }]} currentModelPath="/one.vrm"
      onModelSwitch={() => {}} presets={[preset]} activePreset={preset} onPresetSelect={() => {}}
      conversationOpen={false} studioOpen={false} onToggleStudio={() => {}} speakBot="" /></NavigationGuards></BrowserRouter>,
  );
  const trigger = host.querySelector<HTMLElement>('[title="Change avatar model"]')!;
  const press = async (target: Element) => {
    await act(async () => { target.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true }) as unknown as Event); });
    await act(async () => { (target as HTMLElement).click(); });
  };
  const open = () => !!host.querySelector('input[placeholder*="earch"]');
  await press(trigger);
  assert.equal(open(), true);
  await press(trigger);
  assert.equal(open(), false);
  await press(trigger);
  await press(document.body);
  assert.equal(open(), false);
  const escape = (on: EventTarget) => act(async () => { on.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event); });
  await press(trigger);
  await press(host.querySelector('[title="Rename"]')!);
  const name = () => [...host.querySelectorAll("input")].find((input) => input.value === "One");
  await escape(name()!);
  assert.equal(name() === undefined, true);
  assert.equal(open(), true, "Escape in the rename box leaves the list open");
  await escape(document.body);
  assert.equal(open(), false);
  await press(trigger);
  await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 120)); });
  assert.equal(open(), false);
  assert.equal(window.location.pathname, "/avatar", "the browser's Back closes the list and stays");
});
