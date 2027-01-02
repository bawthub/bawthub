import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { BrowserRouter } from "react-router-dom";
import { NavigationGuards } from "@/lib/navigationGuard";

mock.module("./feedback/FeedbackList", { defaultExport: () => null });
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: undefined }), useBots: () => ({ bots: [], isLoading: false }) } });
mock.module("@/lib/bots/useBotColors", { namedExports: { useBotColors: () => ({}) } });
mock.module("./chat/useChatVoiceControls", { namedExports: { useChatVoiceControls: () => ({ effectiveVoiceId: null }) } });
mock.module("./chat/voice/useSpeakToggle", { namedExports: { useSpeakToggle: () => ({}) } });
mock.module("./avatar/useMotionRecorder", { namedExports: { saveMotionRecordingFromUi: () => {}, SAVE_MOTION_HOTKEY: "" } });

const worn = (over: object = {}) => ({
  path: "/one.vrm", pins: {}, pin: null, defaultPath: "/one.vrm", trying: null, settled: false, justPinned: false, justDefault: false, noteClosed: false, closeNote() {},
  choose() {}, settle() {}, back() {}, setDefault() {}, pinTo() {}, unpin() {}, forget: () => null, ...over,
});

test("the avatar name opens the list and closes it again; a press elsewhere closes it too", async () => {
  Object.assign(globalThis, { ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle.bind(win) });
  const { default: AvatarToolbar } = await import("./AvatarToolbar");
  const preset = { id: "p", name: "Portrait", pos: [0, 0, 0] as [number, number, number], tgt: [0, 0, 0] as [number, number, number] };
  window.history.replaceState({ idx: 0, key: "one", usr: null }, "", "/before");
  window.history.pushState({ idx: 1, key: "two", usr: null }, "", "/avatar");
  const { host } = await mountTest(
    <BrowserRouter><NavigationGuards><AvatarToolbar botLabel="Sample" models={[{ name: "One", path: "/one.vrm", hasPhoto: false }]} currentModelPath="/one.vrm"
      onModelSwitch={() => {}} avatar={worn()} bots={[]} presets={[preset]} activePreset={preset} onPresetSelect={() => {}}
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

test("the list says who wears what, and pins or unpins this bot's avatar (TASK-4741)", async () => {
  Object.assign(globalThis, { ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle.bind(win) });
  const { default: AvatarToolbar } = await import("./AvatarToolbar");
  const preset = { id: "p", name: "Portrait", pos: [0, 0, 0] as [number, number, number], tgt: [0, 0, 0] as [number, number, number] };
  const did: unknown[] = [];
  const bots = ["ada", "bob", "cyd"].map((slug) => ({ slug, name: slug.toUpperCase() })) as never;
  const models = [{ name: "One", path: "/one.vrm", hasPhoto: false }, { name: "Two", path: "/two.vrm", hasPhoto: false }];
  const open = async (over: object, shown: string) => {
    const { host } = await mountTest(
      <BrowserRouter><NavigationGuards><AvatarToolbar botLabel="ADA" models={models} currentModelPath={shown}
        avatar={worn({ pinTo: (path: string) => did.push(path), unpin: () => did.push(null), ...over })} bots={bots}
        onModelSwitch={(path) => did.push(`wear:${path}`)} presets={[preset]} activePreset={preset} onPresetSelect={() => {}}
        conversationOpen={false} studioOpen={false} onToggleStudio={() => {}} speakBot="ada" /></NavigationGuards></BrowserRouter>,
    );
    await act(async () => { host.querySelector<HTMLElement>('[title="Change avatar model"]')!.click(); });
    const button = (label: RegExp) => [...host.querySelectorAll("button")].find((b) => label.test(b.textContent ?? ""));
    const card = (name: string) => [...host.querySelectorAll("button[aria-pressed]")].find((b) => b.querySelector(`p[title="${name}"]`))!.textContent!;
    return { host, button, card };
  };

  let at = await open({}, "/one.vrm");
  assert.match(at.host.textContent!, /Default: One\. Try another without changing the default\./);
  assert.match(at.card("One"), /Default.*ADA.*BOB\+1 more/);
  assert.match(at.card("Two"), /Not assigned/);
  assert.ok(!at.host.querySelector('[aria-label="Pinned"]'));
  await act(async () => { at.button(/Pin to ADA/)!.click(); });

  at = await open({ pin: "/two.vrm", pins: { ada: "/two.vrm" } }, "/two.vrm");
  assert.ok(at.host.querySelector('[aria-label="Pinned"]'));
  assert.match(at.host.textContent!, /Pinned: Two\./);
  assert.match(at.card("Two"), /ADA/);
  assert.ok(!at.button(/Pin to ADA/), "it's already pinned");
  await act(async () => { at.button(/Unpin/)!.click(); });

  at = await open({ pin: "/two.vrm", pins: { ada: "/two.vrm" }, trying: "/one.vrm" }, "/one.vrm");
  assert.ok(!at.host.querySelector('[aria-label="Pinned"]'), "the one shown isn't the pinned one");
  await act(async () => { at.button(/Pin to ADA/)!.click(); });
  at = await open({}, "/one.vrm");
  await act(async () => { at.button(/Two/)!.click(); });
  await act(async () => { at.host.querySelector<HTMLElement>('[aria-label="Close"]')!.click(); });
  assert.deepEqual(did, ["/one.vrm", null, "/one.vrm", "wear:/two.vrm"]);
  at = await open({ setDefault: (path: string) => did.push(`default:${path}`) }, "/two.vrm");
  await act(async () => { at.button(/Set as default/)!.click(); });
  assert.deepEqual(did.slice(4), ["default:/two.vrm"]);
});
