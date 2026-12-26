import assert from "node:assert/strict";
import { test } from "node:test";
import { chatLayoutOf, planLayout, type ChatLayout } from "./chatLayouts";
import { arrangeAvatarPage, useAvatarPane } from "../avatar/avatarPane";
import { useSplitView } from "../chat/useSplitView";
import "../chat/workspaceChatPane";

const ALL: ChatLayout[] = ["messages", "avatar", "both"];
const base = { bot: "ada", callBot: null, pinnedBot: null, wide: false };

test("the selected layout is what the page shows", () => {
  assert.equal(chatLayoutOf("/chat/ada", false), "messages");
  assert.equal(chatLayoutOf("/chat/ada", true), "messages");
  assert.equal(chatLayoutOf("/avatar", false), "avatar");
  assert.equal(chatLayoutOf("/avatar/ada", true), "both");
  for (const path of ["/", "/chat/history", "/ops/turn-logs", "/avatar/animations", "/settings/models"]) {
    assert.equal(chatLayoutOf(path, true), null, path);
  }
});

/** What the page shows after a move: the avatar page's rule in miniature. */
function after(from: ChatLayout | null, to: ChatLayout, now: typeof base | { bot: string; callBot: string | null; pinnedBot: string | null; wide: boolean }) {
  const move = planLayout(to, { ...now, current: from });
  if (!move) return from;
  const path = move.href ?? "/avatar";
  const pinShown = now.wide && !!now.pinnedBot && !move.avatar?.aside;
  return chatLayoutOf(path, !!move.avatar && (move.avatar.conversation || pinShown));
}

test("every layout reaches every other one: phone, desktop, pinned chat, in a call", () => {
  for (const wide of [false, true]) for (const pinnedBot of [null, "ada", "bob"]) for (const callBot of [null, "ada", "bob"]) {
    for (const from of [...ALL, null]) for (const to of ALL) {
      assert.equal(after(from, to, { bot: "ada", callBot, pinnedBot, wide }), to, JSON.stringify({ wide, pinnedBot, callBot, from, to }));
    }
  }
});

test("the selected layout does nothing", () => {
  for (const layout of ALL) assert.equal(planLayout(layout, { ...base, current: layout }), null);
});

test("Avatar and Both switch in place, so the avatar stays loaded", () => {
  assert.equal(planLayout("both", { ...base, current: "avatar" })?.href, null);
  assert.equal(planLayout("avatar", { ...base, current: "both" })?.href, null);
  assert.equal(planLayout("both", { ...base, current: "messages" })?.href, "/avatar");
});

test("the avatar keeps the call's bot; messages open the bot the menu names", () => {
  const now = { ...base, bot: "bob", callBot: "ada" };
  assert.equal(planLayout("both", { ...now, current: "messages" })?.avatar?.bot, "ada");
  assert.equal(planLayout("messages", { ...now, current: "avatar" })?.href, "/chat/bob");
});

test("an unrelated pin steps aside but stays pinned; asking for a pane brings it back", () => {
  useSplitView.getState().setPinnedBot("bob");
  const move = planLayout("both", { ...base, current: "messages", pinnedBot: "bob", wide: true })!;
  assert.deepEqual(move.avatar, { bot: "ada", conversation: true, aside: true });
  arrangeAvatarPage(move.avatar!);
  assert.equal(useSplitView.getState().pinnedBot, "bob");
  assert.equal(useAvatarPane.getState().aside, true);
  useSplitView.getState().clearExtraPanes();
  assert.equal(useAvatarPane.getState().aside, true);
  useSplitView.getState().toggleExtraPane("cam");
  assert.equal(useAvatarPane.getState().aside, false);
});

test("Both uses the chat already pinned to that bot", () => {
  const now = { ...base, pinnedBot: "ada", wide: true };
  assert.deepEqual(planLayout("both", { ...now, current: "avatar" })?.avatar, { bot: "ada", conversation: false, aside: false });
  // A phone doesn't show pins, so the page opens its own conversation.
  assert.equal(planLayout("both", { ...now, wide: false, current: "avatar" })?.avatar?.conversation, true);
});
