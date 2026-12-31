// TASK-4991: the message box's bot picker on the avatar page, and what a refused switch says.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";

class Observer { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, {
  ResizeObserver: Observer, Event: win.Event, CustomEvent: win.CustomEvent, Node: win.Node, Element: win.Element,
  getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
});
mock.module("./chat/stream/useStreamingBotIds", { namedExports: { useStreamingBotIds: () => new Set() } });

test("picking a bot asks the call to move on the avatar page only, and a refusal is said there", async () => {
  const { default: BotDropdown } = await import("./BotDropdown");
  const { default: SwitchRefusedToast } = await import("./avatar/SwitchRefusedToast");
  const { useAppStore } = await import("@/lib/useAppStore");
  const { useNotificationStore } = await import("@/lib/notifications/useNotificationStore");
  const { useSplitView } = await import("./chat/useSplitView");
  const { forgetRefusal, refuseSwitch, useVoiceCallControls } = await import("./voiceCallControls");
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(["bots"], [{ slug: "ada", name: "Ada" }, { slug: "bob", name: "Bob" }]);
  const host = document.body.appendChild(document.createElement("div"));
  const asked: string[] = [];
  const root = createRoot(host);
  let address = "";
  const Address = () => { address = useLocation().pathname; return null; };
  const pickBob = async (path: string) => {
    useAppStore.getState().setSelectedBot("ada");
    await act(async () => root.render(
      <MemoryRouter key={path} initialEntries={[path]}><QueryClientProvider client={client}>
        <BotDropdown selectedBot="ada" /><SwitchRefusedToast /><Address />
      </QueryClientProvider></MemoryRouter>));
    await act(async () => host.querySelector<HTMLElement>('[aria-label^="Selected bot"]')!.click());
    const bob = [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.includes("Bob"));
    assert.ok(bob);
    await act(async () => bob.click());
    return useAppStore.getState().selectedBot;
  };
  const said = () => useNotificationStore.getState().notifications.map((n) => n.message);
  try {
    assert.equal(await pickBob("/avatar/ada"), "bob", "no call: shown at once");
    assert.equal(address, "/avatar/bob", "the address follows the pick (TASK-5013)");
    useSplitView.getState().setPinnedBot("ada");
    await pickBob("/avatar/ada");
    assert.equal(address, "/avatar/bob", "also from a chat pinned beside the avatar");
    useSplitView.getState().setPinnedBot(null);
    useVoiceCallControls.setState({ controls: { inCall: true, callBot: "ada", botLabel: "Ada", switchBot: (bot: string) => { asked.push(bot); } } as never });
    assert.equal(await pickBob("/chat/ada"), "bob", "a chat page opens the bot's chat");
    assert.deepEqual(asked, []);
    await act(async () => refuseSwitch("bob", "bot_unavailable"));
    assert.deepEqual(said(), []);
    assert.equal(await pickBob("/avatar/ada"), "ada", "the call has not moved yet");
    assert.equal(address, "/avatar/ada");
    assert.deepEqual(asked, ["bob"]);
    await act(async () => refuseSwitch("bob", "bot_unavailable"));
    assert.deepEqual(said(), ["Bob can't take calls right now. You're still talking to Ada."]);
    await act(async () => forgetRefusal());
    assert.deepEqual(said(), []);
  } finally {
    useVoiceCallControls.setState({ controls: null });
    forgetRefusal();
    await act(async () => root.unmount());
    client.clear();
  }
});
