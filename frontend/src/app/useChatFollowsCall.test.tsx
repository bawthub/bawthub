// TASK-4241, TASK-4755: which pages and pins move along when a live call goes on with another bot.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";

Object.assign(globalThis, { Event: win.Event, CustomEvent: win.CustomEvent });

test("the chat, avatar and pin on screen move from the call's old bot to its new one; everything else stays", async () => {
  const { useChatFollowsCall } = await import("./useChatFollowsCall");
  const { useSplitView } = await import("./chat/useSplitView");
  const { useAvatarPane } = await import("./avatar/avatarPane");
  const { useVoiceCallControls } = await import("./voiceCallControls");
  const { pickBot } = await import("./avatar/overlayBotPick");
  const { showCallMoved } = await import("./callSwitch");
  const size = (width: number) => Object.assign(window, {
    innerWidth: width,
    innerHeight: 900,
    matchMedia: () => ({ matches: width >= 1000, addEventListener() {}, removeEventListener() {} }),
  });
  size(1440);
  function Shell() { useChatFollowsCall(); return null; }
  const router = createMemoryRouter([{ path: "*", element: <Shell /> }], { initialEntries: ["/chat/ada"] });
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<RouterProvider router={router} />));
  /** The page and the pin after a call moves from ada to bob. */
  const after = async (path: string, pinnedBot: string | null = null, from: string | null = "ada") => {
    useSplitView.setState({ pinnedBot });
    await act(async () => { await router.navigate(path); });
    await act(async () => showCallMoved("bob", from));
    return [router.state.location.pathname, useSplitView.getState().pinnedBot];
  };
  const pages = ["/", "/tasks", "/media/playground", "/chat/history", "/settings"];
  try {
    assert.deepEqual(await after("/chat/ada"), ["/chat/bob", null]);
    assert.deepEqual(await after("/chat/cam/thread-1"), ["/chat/bob", null]);
    assert.deepEqual(await after("/avatar/ada"), ["/avatar/bob", null]);
    assert.deepEqual(await after("/avatar"), ["/avatar/bob", null]);

    for (const page of pages) {
      assert.deepEqual(await after(page), [page, null]);
      assert.deepEqual(await after(page, "ada"), [page, "bob"]);
      assert.deepEqual(await after(page, "cam"), [page, "cam"], "a pin of another bot was chosen");
      assert.deepEqual(await after(page, "bob"), [page, "bob"]);
      assert.deepEqual(await after(page, "ada", null), [page, "ada"], "nobody knows whose call it was");
    }

    // Beside another chat only the pin moves; without one the page is the pin's chat.
    assert.deepEqual(await after("/chat/cam", "ada"), ["/chat/cam", "bob"]);
    assert.deepEqual(await after("/chat/ada", "ada"), ["/chat/bob", "bob"]);
    assert.deepEqual(await after("/chat/ada", "cam"), ["/chat/bob", "cam"]);
    assert.deepEqual(await after("/avatar/ada", "ada"), ["/avatar/bob", "bob"]);
    assert.deepEqual(await after("/avatar/ada", "cam"), ["/avatar/bob", "cam"]);

    // TASK-4991: picked by hand on the avatar page, the new bot takes the pin beside it; a later switch by voice doesn't.
    useVoiceCallControls.setState({ controls: { inCall: true, callBot: "ada", switchBot() {} } as never });
    pickBot("/avatar/ada", "bob", () => assert.fail("shown before the call moved"));
    assert.deepEqual(await after("/avatar/ada", "cam"), ["/avatar/bob", "bob"]);
    assert.deepEqual(await after("/avatar/ada", "cam"), ["/avatar/bob", "cam"]);
    useVoiceCallControls.setState({ controls: null });

    // A split that already shows the new bot's chat stays as it is.
    const leave = useVoiceCallControls.getState().registerPane("bob");
    assert.deepEqual(await after("/chat/ada"), ["/chat/ada", null]);
    assert.deepEqual(await after("/chat/bob", "ada"), ["/chat/bob", "ada"]);
    leave();

    // A pin that isn't on screen stays: stepped aside on the avatar page, or on a phone.
    useSplitView.setState({ pinnedBot: "ada" });
    useAvatarPane.setState({ aside: true });
    await act(async () => { await router.navigate("/avatar/ada"); });
    await act(async () => showCallMoved("bob", "ada"));
    assert.equal(router.state.location.pathname, "/avatar/bob");
    assert.equal(useSplitView.getState().pinnedBot, "ada");
    assert.equal(useAvatarPane.getState().aside, true);
    useAvatarPane.setState({ aside: false });
    size(390);
    for (const page of pages) assert.deepEqual(await after(page, "ada"), [page, "ada"]);
    assert.deepEqual(await after("/chat/ada", "ada"), ["/chat/bob", "ada"]);
    assert.deepEqual(await after("/avatar/ada", "ada"), ["/avatar/bob", "ada"]);
  } finally {
    useSplitView.setState({ pinnedBot: null });
    useAvatarPane.setState({ aside: false });
    await act(async () => root.unmount());
  }
});
