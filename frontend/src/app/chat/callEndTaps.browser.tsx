// TASK-4539: End answers a tap in the first frame drawn after it, and always
// before the work of hanging up starts, however slow the phone or late its
// frames; fast repeat taps never call back; nothing in the row moves.
// TASK-4782: judged by the order of events, never by milliseconds, which mostly
// measure how busy the test machine is.
// Run: node scripts/browser-checks/run.mjs call-end-taps
import { PRESSED_ATTRIBUTE } from "@/lib/pressFeedback";
import { APPEARED_MS } from "@/lib/endTapGuard";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

type Page = { __tap: (x: number, y: number) => Promise<void>; __slowCpu: (rate: number) => Promise<void> };
const page = window as unknown as Page;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const store = useVoiceCallControls;
const end = () => [...document.querySelectorAll<HTMLButtonElement>("[data-testid=call-end]")].find((node) => node.offsetWidth > 0);
const mic = () => [...document.querySelectorAll<HTMLButtonElement>("[data-testid=call-mute]")].find((node) => node.offsetWidth > 0);
const call = () => document.querySelector<HTMLButtonElement>('button[aria-label="Start voice call"]');
const isEnding = () => /^End(ing|ed)$/.test(end()?.textContent ?? "");

/** Whether it came true before we gave up on it. */
async function becomes(what: () => boolean, withinMs = 10_000): Promise<boolean> {
  for (const until = performance.now() + withinMs; performance.now() < until; await wait(20)) if (what()) return true;
  return what();
}
/** The button once it takes taps: at rest, past the moment End ignores them after appearing (endTapGuard), and with no page animation over it. */
async function still(name: string, find: () => HTMLButtonElement | null | undefined): Promise<HTMLButtonElement> {
  let at = "", since = 0;
  const rests = () => {
    const { x, y, width, height } = find()?.getBoundingClientRect() ?? {};
    const now = `${x} ${y} ${width} ${height}`;
    if (now !== at || document.documentElement.matches(":active-view-transition")) { at = now; since = performance.now(); }
    return !!find() && performance.now() - since > APPEARED_MS + 200;
  };
  if (!await becomes(rests)) throw new Error(`${name} never came to rest on screen`);
  return find()!;
}

/** As slow as a phone closing its audio and reloading the chat. */
const HANG_UP_BLOCKS_MS = 300;
/** A frame this late is one a busy phone really draws. */
const LATE_FRAME_MS = 400;
const block = (ms: number) => { const until = performance.now() + ms; while (performance.now() < until) { /* busy */ } };

let hangUps = 0;
const setCall = (over: Partial<VoiceCallControls> = {}) => store.getState().setControls({
  inCall: true, isStarting: false, botLabel: "Alpha", callDuration: 65, isMuted: false, isPaused: false, conversationPhase: "listening",
  callBot: "alpha", setMuted: (isMuted) => setCall({ ...over, isMuted }), setPaused() {}, sendNow: () => true, sendText: () => true,
  cancelPending: () => true, startOver: () => true, stopTalking: () => true, micLevel: () => 0.4, voices: [], voiceId: null, setVoice() {}, speed: null, setSpeed() {}, switchBot() {}, async setSpeaker() { return true; },
  hangUp: () => { hangUps++; block(HANG_UP_BLOCKS_MS); store.getState().setControls(null); },
  ...over,
});
/** A sample call that has connected. One that hasn't is hung up 8 s after the call-window socket drops, and nothing here answers that socket. */
const callIsOn = async () => {
  await becomes(() => !store.getState().ending);
  hangUps = 0;
  setCall();
  store.setState({ callConnected: true });
  return still("End", end);
};

/** Whether the first frame after the finger's touch showed the button pressed, and whether the first frame showing `changed` came before `worked`. */
async function touchToChange(target: HTMLElement, changed: () => boolean, worked = () => false): Promise<{ pressed: boolean; first: boolean }> {
  const box = target.getBoundingClientRect();
  let touched = false, pressed: boolean | undefined, first: boolean | undefined;
  window.addEventListener("pointerdown", () => { touched = true; }, { capture: true, once: true });
  const look = () => {
    if (touched) pressed ??= changed() || target.hasAttribute(PRESSED_ATTRIBUTE);
    if (touched && changed()) first = !worked();
    else if (first === undefined) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  await page.__tap(box.left + box.width / 2, box.top + box.height / 2);
  await becomes(() => first !== undefined);
  first ??= false; // stops looking
  return { pressed: !!pressed, first };
}

export async function verifyCallEndTaps() {
  const checks: Record<string, boolean> = {};
  const fast = (what: string, { pressed, first }: { pressed: boolean; first: boolean }) => {
    checks[`${what} answers the touch in the next frame drawn`] = pressed;
    checks[`${what} shows the result before the work starts`] = first;
  };
  let asked = false;
  // Taken back at once: a real start would put its own call, with no server to answer it, over the samples.
  const off = store.subscribe((s) => { if (s.startRequested) { asked = true; s.clearStartRequest(); } });
  try {
    const box = (await callIsOn()).getBoundingClientRect();
    await page.__tap(box.left + box.width / 2, box.bottom + 2);
    checks["a tap 2 px below End hangs up"] = await becomes(() => hangUps === 1);
    const edge = (await callIsOn()).getBoundingClientRect();
    await page.__tap(edge.right + 9, edge.top + 4);
    checks["a tap 9 px right of End hangs up"] = await becomes(() => hangUps === 1);
    checks["End is thumb-sized on a phone"] = innerWidth >= 560 || (edge.width === 56 && edge.height === 40);
    checks["End's reach doesn't widen the page"] = document.documentElement.scrollWidth <= innerWidth;

    for (const rate of [1, 6]) {
      const cpu = rate === 1 ? "" : `, CPU ${rate}x slower`;
      await callIsOn();
      asked = false;
      await page.__slowCpu(rate);
      const mute = mic()!;
      fast(`Mute${cpu}`, await touchToChange(mute, () => mute.ariaPressed === "true"));
      const button = await still("End", end), before = button.getBoundingClientRect();
      const micRight = mic()!.getBoundingClientRect().right;
      // A busy machine can deliver the last of these taps once the ended call has
      // gone. That one really is for the Call button, so it doesn't count.
      const endedAt = { tapped: 0, gone: 0 };
      const tooLate = (e: Event) => {
        endedAt.tapped ||= performance.now();
        if (endedAt.gone) e.stopImmediatePropagation();
      };
      window.addEventListener("click", tooLate, true);
      const watch = store.subscribe((s, was) => { if (was.ending && !s.ending) endedAt.gone ||= performance.now(); });
      fast(`End${cpu}`, await touchToChange(button, isEnding, () => hangUps > 0));
      const x = before.left + before.width / 2, y = before.top + before.height / 2;
      let taps = 0, moved = false, micMoved = false, micLit = false, faded = false;
      while (!endedAt.gone && performance.now() - endedAt.tapped < 5000) {
        await page.__tap(x, y);
        if (endedAt.gone) break;
        taps++;
        const box = end()?.getBoundingClientRect();
        moved ||= !box || Math.abs(box.right - before.right) > 0.6 || Math.abs(box.top - before.top) > 0.6;
        faded ||= !!end() && getComputedStyle(end()!).opacity !== "1";
        micMoved ||= Math.abs((mic()?.getBoundingClientRect().right ?? 0) - micRight) > 0.6;
        micLit ||= !!mic() && getComputedStyle(mic()!).backgroundColor !== "rgba(0, 0, 0, 0)";
        await wait(60);
      }
      watch();
      window.removeEventListener("click", tooLate, true);
      // Slowed 6x on a busy machine, none may get through in time.
      if (rate === 1) checks["more taps landed while the call was ending"] = taps > 0;
      checks[`the ended call stays long enough for repeat taps${cpu}`] = endedAt.gone - endedAt.tapped > 1300;
      checks[`repeat taps hang up once (${hangUps})${cpu}`] = hangUps === 1;
      checks[`repeat taps never call back${cpu}`] = !asked;
      checks[`End keeps its place while it shows the call ended${cpu}`] = !moved;
      checks[`End stays readable while the call ends${cpu}`] = !faded;
      checks[`Mute stays put and looks off while the call ends${cpu}`] = !micMoved && !micLit;
      await page.__slowCpu(1);
      checks[`the call button is back${cpu}`] = await becomes(() => !!call() && !end());
    }

    const button = await callIsOn();
    const frame = window.requestAnimationFrame;
    window.requestAnimationFrame = (draw) => frame(() => setTimeout(() => frame(draw), LATE_FRAME_MS));
    try {
      const { first } = await touchToChange(button, isEnding, () => hangUps > 0);
      checks["End, frame drawn late, shows the result before the work starts"] = first;
    } finally {
      window.requestAnimationFrame = frame;
    }
    await becomes(() => !store.getState().ending);
    checks["a hang-up behind a late frame still happens once"] = hangUps === 1;

    for (const rate of [1, 6]) {
      const cpu = rate === 1 ? "" : `, CPU ${rate}x slower`;
      const button = await still("Call", call);
      await page.__slowCpu(rate);
      asked = false;
      fast(`Call${cpu}`, await touchToChange(button, () => !call(), () => asked));
      await page.__slowCpu(1);
      checks[`a deliberate tap calls${cpu}`] = await becomes(() => asked);
    }
  } finally {
    off();
    await page.__slowCpu(1);
    store.getState().setControls(null);
    store.setState({ ending: null, callConnected: false });
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
