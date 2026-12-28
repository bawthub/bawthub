/** TASK-4563: a bot's menu on Home can call it and show its avatar. */
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import { before, beforeEach, mock, test } from "node:test";
import { act } from "react";
import { useVoiceCallControls, type VoiceCallControls } from "@/app/voiceCallControls";

let voiceConfigured = true;
mock.module("@/app/VoiceCapability", { namedExports: { useVoiceConfigured: () => voiceConfigured } });
mock.module("@/lib/bots/BotChip", { namedExports: { BotChip: () => null } });
let HomeBotMenu: typeof import("./HomeBotMenu").default;
before(async () => { ({ default: HomeBotMenu } = await import("./HomeBotMenu")); });

const liveCall = (callBot: string, hangUp = () => {}) =>
  ({ inCall: true, isStarting: false, callBot, botLabel: callBot, hangUp }) as unknown as VoiceCallControls;

let log: string[] = [];
beforeEach(() => {
  voiceConfigured = true;
  log = [];
  useVoiceCallControls.setState({ controls: null, localControls: null, ending: null, startRequested: false, requestedBot: null });
});

async function openMenu() {
  await mountTest(
    <HomeBotMenu
      slug="ada" name="Ada" palette={null} pinned={false} anchor={document.body}
      onViewAvatar={() => log.push("avatar")} onTogglePin={() => log.push("pin")}
      onMoreActions={() => log.push("more")} onClose={() => log.push("close")}
    />,
  );
  return [...document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
}
const press = (item: HTMLButtonElement) => act(async () => item.click());

test("Call and View avatar come first, and Open chat is not repeated", async () => {
  const items = await openMenu();
  assert.deepEqual(items.map((i) => i.textContent?.slice(0, 11)), ["Call", "View avatar", "Pin to fron", "More bot ac"]);
});

test("Call closes the menu and starts a call with this bot", async () => {
  const [call] = await openMenu();
  await press(call);
  assert.deepEqual(log, ["close"]);
  const { startRequested, requestedBot } = useVoiceCallControls.getState();
  assert.deepEqual({ startRequested, requestedBot }, { startRequested: true, requestedBot: "ada" });
});

test("View avatar closes the menu, then opens the avatar", async () => {
  const items = await openMenu();
  await press(items[1]);
  assert.deepEqual(log, ["close", "avatar"]);
});

test("a call with another bot turns Call and View avatar off until it ends, and Pin takes focus", async () => {
  useVoiceCallControls.setState({ controls: liveCall("bob") });
  const [call, avatar, pin] = await openMenu();
  assert.equal(call.textContent, "Call in another chat");
  assert.equal(call.disabled, true);
  assert.equal(avatar.disabled, true);
  assert.ok(document.activeElement === pin);
  await press(call);
  await press(avatar);
  assert.equal(useVoiceCallControls.getState().startRequested, false);
  assert.deepEqual(log, []);
  await act(async () => useVoiceCallControls.setState({ controls: null }));
  assert.equal(call.textContent, "Call ended");
  await act(async () => useVoiceCallControls.setState({ ending: null }));
  assert.deepEqual([call.disabled, avatar.disabled], [false, false]);
});

test("in a call with this bot, the item ends it", async () => {
  useVoiceCallControls.setState({ controls: liveCall("ada") });
  const [call, avatar] = await openMenu();
  assert.equal(call.textContent, "End call");
  assert.equal(avatar.disabled, false);
  await press(call);
  assert.equal(useVoiceCallControls.getState().startRequested, false);
  assert.ok(useVoiceCallControls.getState().ending, "the call is being hung up");
});

test("without voice on this install there is no Call", async () => {
  voiceConfigured = false;
  const items = await openMenu();
  assert.equal(items[0].textContent, "View avatar");
});
