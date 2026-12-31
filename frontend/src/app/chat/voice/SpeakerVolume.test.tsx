import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { Window } from "happy-dom";
import type React from "react";
import type { PreferencesContext as PreferencesContextType } from "@/lib/preferences";

// React picks how it listens for input when it loads, so the DOM comes first.
const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  localStorage: { configurable: true, value: win.localStorage },
  requestAnimationFrame: { configurable: true, value: () => 0 }, cancelAnimationFrame: { configurable: true, value: () => {} },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("TASK-4922: the speaker mutes on click; right-click or a hold opens the volume, and moving it unmutes", async () => {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { PreferencesContext } = await import("@/lib/preferences");
  const { useSpeakerMuteStore } = await import("@/lib/speakerMute");
  const { VoiceStopControl } = await import("./VoiceStopButton");
  const { OUTPUT_VOLUME_PREF_KEY, STREAMING_VOICE_PREF_KEY } = await import("./voicePrefs");
  mock.timers.enable({ apis: ["setTimeout"] });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const saved: unknown[] = [];
  const preferences = {
    get: <T,>(key: string, fallback: T) => (key === STREAMING_VOICE_PREF_KEY ? { b: true } : fallback) as T,
    set: (key: string, value: unknown) => { saved.push([key, value]); },
  } as unknown as React.ContextType<typeof PreferencesContextType>;
  await act(async () => root.render(
    <PreferencesContext.Provider value={preferences}>
      <div data-composer-root="">
        <textarea />
        <VoiceStopControl playing={false} onStop={() => {}} muteBot="b" />
      </div>
    </PreferencesContext.Provider>,
  ));
  const button = host.querySelector("button")!;
  const slider = () => document.querySelector<HTMLInputElement>('[role="dialog"][aria-label="Volume"] input');
  const muted = () => useSpeakerMuteStore.getState().mutedByBot.b === true;
  const pointer = (type: string, init: object) =>
    act(async () => { button.dispatchEvent(new win.PointerEvent(type, { bubbles: true, ...init }) as unknown as Event); });
  const mouse = (type: string, detail = 1) =>
    act(async () => { button.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, detail }) as unknown as Event); });
  const touch = { pointerId: 1, pointerType: "touch", button: 0, clientX: 5, clientY: 5 };
  try {
    await mouse("click");
    assert.equal(muted(), true, "a click mutes");
    assert.ok(!slider(), "and opens nothing");

    await mouse("contextmenu");
    assert.ok(slider(), "right-click opens the slider");
    assert.equal(muted(), true, "without unmuting");
    assert.match(slider()!.closest("label")!.textContent!, /Muted/);
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(slider(), "0.5");
      slider()!.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    });
    assert.deepEqual(saved, [[OUTPUT_VOLUME_PREF_KEY, 0.5]]);
    assert.equal(muted(), false, "moving the slider unmutes");
    assert.ok(slider(), "and leaves it open");
    await mouse("contextmenu");
    assert.ok(!slider(), "a second right-click closes it");

    await pointer("pointerdown", touch);
    await act(async () => mock.timers.tick(500));
    assert.ok(slider(), "a hold opens the slider");
    await mouse("contextmenu");
    assert.ok(slider(), "the contextmenu a hold raises doesn't shut it");
    await pointer("pointerup", touch);
    await mouse("click");
    assert.equal(muted(), false, "letting go doesn't mute");
    await mouse("click");
    assert.equal(muted(), true, "the next tap does");

    const draft = host.querySelector("textarea")!;
    draft.focus();
    for (const edit of ["input", "paste"]) {
      if (!slider()) await mouse("contextmenu");
      assert.ok(slider());
      await act(async () => { draft.dispatchEvent(new win.Event(edit, { bubbles: true }) as unknown as Event); });
      assert.ok(!slider(), `${edit} in the message box closes the slider`);
      assert.ok(document.activeElement === draft, "and leaves the caret there");
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useSpeakerMuteStore.setState({ mutedByBot: {} });
    mock.timers.reset();
  }
});
