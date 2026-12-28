// TASK-4564: what this browser keeps for a bot follows a change of its ID.
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import { test } from "node:test";

test("messages on screen take a bot's new name at once, before and after its ID changes", async () => {
  const { showCurrentBots } = await import("./followRenamedBots");
  const { useChatStore } = await import("./chat/useChatStore");
  const { normalizeMessageAuthor } = await import("./chat/messageAuthor");
  const by = (entity_type: string, entity_id: string, display_name: string) =>
    normalizeMessageAuthor({ entity_type, entity_id, status: "canonical", display_name, color: "amber" });
  useChatStore.getState().setMessages("front-desk", [
    { id: "a", role: "assistant", content: "hi", author: by("bot", "front-desk", "Front Desk") },
    { id: "b", role: "user", content: "hello", author: by("user", "front-desk", "Pat") },
    { id: "c", role: "assistant", content: "bye", author: by("bot", "deleted", "Gone") },
    { id: "d", role: "user", content: "hey", author: by("bot", "front@desk", "Theirs") },
  ]);
  const shown = () => useChatStore.getState().getBotState("front-desk").messages.map((m) => [m.author?.displayName, m.author?.color]);

  showCurrentBots([{ slug: "front-desk", name: "Willow", color: null, display_color: "amber", aliases: [] }]);
  assert.deepEqual(shown(), [["Willow", "amber"], ["Pat", "amber"], ["Gone", "amber"], ["Theirs", "amber"]]);

  showCurrentBots([{ slug: "hazel", name: "Hazel", color: "teal", display_color: "rose", aliases: ["frontdesk"] }]);
  assert.deepEqual(shown(), [["Hazel", "teal"], ["Pat", "amber"], ["Gone", "amber"], ["Theirs", "amber"]]);
  const before = useChatStore.getState().bots;
  showCurrentBots([{ slug: "hazel", name: "Hazel", color: "teal", display_color: "rose", aliases: ["frontdesk"] }]);
  assert.equal(useChatStore.getState().bots, before, "an unchanged list redraws nothing");
});

test("panes, unsent text, mute, prompt history and the assistant's bot follow the new ID", async () => {
  const { followRenamedBots } = await import("./followRenamedBots");
  const { useSplitView } = await import("./chat/useSplitView");
  const { useChatUiStore } = await import("./chat/useChatUiStore");
  const { useSpeakerMuteStore } = await import("@/lib/speakerMute");
  const { readRevisions, writeRevisions } = await import("./(app)/(dashboard)/tools/bots/_lib/revisions");
  const { readDevicePreference, writeDevicePreference } = await import("@/lib/devicePreference");
  const { DEVICE_PREF_KEYS } = await import("@/lib/prefKeys");

  useSplitView.setState({ pinnedBot: "old-one", extraPanes: ["new-one", "other", "old-one"], autopilotOff: ["old-one"] });
  useChatUiStore.getState().setDraft("old-one", "half a thought");
  useChatUiStore.getState().setDraft("other", "mine");
  useSpeakerMuteStore.getState().setMuted("old-one", true);
  writeRevisions("old-one", [{ id: "1", timestamp: 1, prompt: "p", label: "l" }]);
  writeDevicePreference(DEVICE_PREF_KEYS.assistantBot, "old-one");

  followRenamedBots([{ slug: "old-one", aliases: [] }, { slug: "other", aliases: ["gone"] }]);
  assert.equal(useSplitView.getState().pinnedBot, "old-one", "nothing moves while the bot has its ID");

  followRenamedBots([{ slug: "new-one", aliases: ["oldone"] }, { slug: "other", aliases: [] }]);
  const { pinnedBot, extraPanes, autopilotOff } = useSplitView.getState();
  assert.deepEqual({ pinnedBot, extraPanes, autopilotOff }, { pinnedBot: "new-one", extraPanes: ["other"], autopilotOff: ["new-one"] });
  const { byBot } = useChatUiStore.getState();
  assert.deepEqual([byBot["new-one"].draft, byBot.other.draft, "old-one" in byBot], ["half a thought", "mine", false]);
  assert.deepEqual(useSpeakerMuteStore.getState().mutedByBot, { "new-one": true });
  assert.deepEqual([readRevisions("new-one").length, readRevisions("old-one").length], [1, 0]);
  assert.equal(readDevicePreference(DEVICE_PREF_KEYS.assistantBot), "new-one");
});
