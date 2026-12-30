import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import "../chat/testLocalStorage";
import { refuseSwitch, SWITCH_REFUSED_MS, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { pickOverlayBot, switchRefusedText } from "./overlayBotPick";

const fresh = useVoiceCallControls.getState();
let shown: string[] = [];
let asked: string[] = [];
const pick = (bot: string) => pickOverlayBot(bot, (b) => { shown.push(b); });
const call = (patch: Partial<VoiceCallControls>) => useVoiceCallControls.setState({
  controls: { inCall: true, isStarting: false, callBot: "bot-a", switchBot: (bot: string) => { asked.push(bot); }, ...patch } as VoiceCallControls,
});

beforeEach(() => {
  shown = []; asked = [];
  useVoiceCallControls.setState(fresh, true);
});

test("without a call the picked bot is shown", () => {
  pick("bot-b");
  assert.deepEqual([shown, asked], [["bot-b"], []]);
});

test("during a call the call is asked to move, and the window waits for it", () => {
  call({});
  pick("bot-b");
  assert.deepEqual([shown, asked], [[], ["bot-b"]]);
  pick("bot-a");
  assert.deepEqual([shown, asked], [["bot-a"], ["bot-b", "bot-a"]]);
});

test("a call still connecting keeps its bot and says so for a moment", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  call({ inCall: false, isStarting: true });
  pick("bot-b");
  assert.deepEqual([shown, asked], [[], []]);
  assert.match(switchRefusedText(useVoiceCallControls.getState().switchRefused!, "Bot B", "Bot A"), /still connecting. Pick Bot B again/);
  mock.timers.tick(SWITCH_REFUSED_MS);
  assert.equal(useVoiceCallControls.getState().switchRefused, null);
  mock.timers.reset();
});

test("a refusal names who is still on the call", () => {
  assert.equal(switchRefusedText({ bot: "b", reason: "bot_unavailable" }, "Bot B", "Bot A"), "Bot B can't take calls right now. You're still talking to Bot A.");
  assert.equal(switchRefusedText({ bot: "b", reason: "page_unavailable" }, "Bot B", "Bot A"), "Couldn't switch to Bot B. You're still talking to Bot A. Try again.");
});

test("a refusal goes as soon as it is out of date, and a fresh one stays", () => {
  const refused = () => useVoiceCallControls.getState().switchRefused;
  const refuse = (reason = "page_unavailable") => { call({}); refuseSwitch("bot-b", reason); };
  refuse();
  pick("bot-b"); // tried again
  assert.equal(refused(), null);
  refuseSwitch("bot-b", "bot_unavailable"); // and refused again
  call({ callDuration: 5 });
  assert.equal(refused()?.reason, "bot_unavailable");
  call({ callBot: "bot-b" }); // moved, by voice or from another window
  assert.equal(refused(), null);
  refuse();
  useVoiceCallControls.setState({ controls: null }); // hung up
  assert.equal(refused(), null);
  call({ inCall: false, isStarting: true });
  pick("bot-b");
  assert.equal(refused()?.reason, "connecting");
  call({}); // connected
  assert.equal(refused(), null);
  call({ reconnecting: true });
  refuseSwitch("bot-b", "connecting");
  call({});
  assert.equal(refused(), null);
});
