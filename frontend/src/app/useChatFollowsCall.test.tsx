// TASK-4241: which pages move along when a live call goes on with another bot.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";

Object.assign(globalThis, { Event: win.Event, CustomEvent: win.CustomEvent });

test("the open chat or avatar moves to the call's new bot; any other page, and a split showing it, stay", async () => {
  const { useChatFollowsCall } = await import("./useChatFollowsCall");
  const { useSplitView } = await import("./chat/useSplitView");
  const { useVoiceCallControls } = await import("./voiceCallControls");
  const { showCallMoved } = await import("./callSwitch");
  const wide = { matches: true, addEventListener() {}, removeEventListener() {} };
  Object.assign(window, { matchMedia: () => wide });
  function Shell() { useChatFollowsCall(); return null; }
  const router = createMemoryRouter([{ path: "*", element: <Shell /> }], { initialEntries: ["/chat/ada"] });
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<RouterProvider router={router} />));
  const after = async (path: string) => {
    await act(async () => { await router.navigate(path); });
    await act(async () => showCallMoved("bob"));
    return router.state.location.pathname;
  };
  try {
    assert.equal(await after("/chat/ada"), "/chat/bob");
    assert.equal(await after("/chat/cam/thread-1"), "/chat/bob");
    assert.equal(await after("/avatar/ada"), "/avatar/bob");
    assert.equal(await after("/avatar"), "/avatar/bob");
    for (const page of ["/", "/tasks", "/chat/history", "/settings"]) assert.equal(await after(page), page);

    // A split that already shows the new bot's chat stays as it is.
    const leave = useVoiceCallControls.getState().registerPane("bob");
    assert.equal(await after("/chat/ada"), "/chat/ada");
    leave();

    // Beside the avatar the pinned chat is the conversation, so the pin moves.
    useSplitView.setState({ pinnedBot: "ada" });
    await after("/chat/ada");
    assert.equal(useSplitView.getState().pinnedBot, "ada");
    await after("/avatar/ada");
    assert.equal(useSplitView.getState().pinnedBot, "bob");
  } finally {
    useSplitView.setState({ pinnedBot: null });
    await act(async () => root.unmount());
  }
});
