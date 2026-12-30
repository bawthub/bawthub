// TASK-4539: End answers a tap within 100 ms, and always before the work of
// hanging up starts, however slow the phone or late its frames; fast repeat taps
// never call back; nothing in the row moves.
// Run: node scripts/browser-checks/run.mjs call-end-taps
import { PRESSED_ATTRIBUTE } from "@/lib/pressFeedback";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

type Page = { __tap: (x: number, y: number) => Promise<void>; __slowCpu: (rate: number) => Promise<void> };
const page = window as unknown as Page;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const store = useVoiceCallControls;
const end = () => [...document.querySelectorAll<HTMLButtonElement>("[data-testid=call-end]")].find((node) => node.offsetWidth > 0);
const call = () => document.querySelector<HTMLButtonElement>('button[aria-label="Start voice call"]');

/** As slow as a phone closing its audio and reloading the chat. */
const HANG_UP_BLOCKS_MS = 300;
/** A frame this late is one a busy phone really draws. */
const LATE_FRAME_MS = 400;
const block = (ms: number) => { const until = performance.now() + ms; while (performance.now() < until) { /* busy */ } };

let hangUps = 0;
const callIsOn = (over: Partial<VoiceCallControls> = {}) => store.getState().setControls({
  inCall: true, isStarting: false, botLabel: "Alpha", callDuration: 65, isMuted: false, isPaused: false, conversationPhase: "listening",
  callBot: "alpha", setMuted: (isMuted) => callIsOn({ ...over, isMuted }), setPaused() {}, sendNow: () => true, sendText: () => true,
  cancelPending: () => true, startOver: () => true, stopTalking: () => true, micLevel: () => 0.4, voices: [], voiceId: null, setVoice() {}, speed: null, setSpeed() {}, switchBot() {}, async setNarrator() {},
  hangUp: () => { hangUps++; block(HANG_UP_BLOCKS_MS); store.getState().setControls(null); },
  ...over,
});

/** Milliseconds from the finger's touch until a frame shows the button pressed, and whether the first frame showing `changed` came before `worked`. */
async function touchToChange(target: HTMLElement, changed: () => boolean, worked = () => false): Promise<{ pressed: number; first: boolean }> {
  const box = target.getBoundingClientRect();
  let touched = 0, first = false;
  window.addEventListener("pointerdown", (e) => { touched = e.timeStamp; }, { capture: true, once: true });
  const shows = (what: () => boolean) => Promise.race([wait(5000).then(() => Infinity), new Promise<number>((resolve) => {
    const look = () => {
      if (touched && what()) { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => resolve(performance.now() - touched); port2.postMessage(0); }
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  })]);
  const both = Promise.all([shows(() => changed() || target.hasAttribute(PRESSED_ATTRIBUTE)), shows(() => changed() && ((first = !worked()), true))]);
  void page.__tap(box.left + box.width / 2, box.top + box.height / 2);
  const [pressed, done] = await both;
  return { pressed, first: first && done < Infinity };
}

export async function verifyCallEndTaps() {
  const checks: Record<string, boolean> = {};
  // Slowed 6x, the time taken mostly measures how busy the test machine is, so only the order counts there.
  const fast = (what: string, rate: number, { pressed, first }: { pressed: number; first: boolean }) => {
    if (rate === 1) checks[`${what} answers the touch within 100 ms (${Math.round(pressed)} ms)`] = pressed < 100;
    checks[`${what} shows the result before the work starts (${Math.round(pressed)} ms)`] = first;
  };
  let asked = false;
  const mic = () => [...document.querySelectorAll<HTMLButtonElement>("[data-testid=call-mute]")].find((node) => node.offsetWidth > 0);
  const off = store.subscribe((s) => { asked ||= s.startRequested; });
  try {
    callIsOn();
    await wait(700);
    const box = end()!.getBoundingClientRect();
    await page.__tap(box.left + box.width / 2, box.bottom + 2);
    await wait(600);
    checks["a tap 2 px below End hangs up"] = hangUps === 1;
    await wait(1500);
    callIsOn();
    await wait(700);
    hangUps = 0;
    const edge = end()!.getBoundingClientRect();
    await page.__tap(edge.right + 9, edge.top + 4);
    await wait(600);
    checks["a tap 9 px right of End hangs up"] = hangUps === 1;
    checks["End is thumb-sized on a phone"] = innerWidth >= 560 || (edge.width === 56 && edge.height === 40);
    checks["End's reach doesn't widen the page"] = document.documentElement.scrollWidth <= innerWidth;
    await wait(1500);

    for (const rate of [1, 6]) {
      const cpu = rate === 1 ? "" : `, CPU ${rate}x slower`;
      callIsOn();
      await wait(700);
      await page.__slowCpu(rate);
      const mute = mic()!;
      fast(`Mute${cpu}`, rate, await touchToChange(mute, () => mute.ariaPressed === "true"));
      await wait(300);
      const button = end()!, before = button.getBoundingClientRect(), started = performance.now();
      hangUps = 0;
      fast(`End${cpu}`, rate, await touchToChange(button, () => /^End(ing|ed)$/.test(end()?.textContent ?? ""), () => hangUps > 0));
      const x = before.left + before.width / 2, y = before.top + before.height / 2;
      const micRight = mic()!.getBoundingClientRect().right;
      let called = false, moved = false, micMoved = false, micLit = false, faded = false;
      while (performance.now() - started < 1300) {
        await page.__tap(x, y);
        const box = end()?.getBoundingClientRect();
        called ||= store.getState().startRequested;
        moved ||= !box || Math.abs(box.right - before.right) > 0.6 || Math.abs(box.top - before.top) > 0.6;
        faded ||= !!end() && getComputedStyle(end()!).opacity !== "1";
        micMoved ||= Math.abs((mic()?.getBoundingClientRect().right ?? 0) - micRight) > 0.6;
        micLit ||= !!mic() && getComputedStyle(mic()!).backgroundColor !== "rgba(0, 0, 0, 0)";
        await wait(60);
      }
      checks[`repeat taps hang up once (${hangUps})${cpu}`] = hangUps === 1;
      checks[`repeat taps never call back${cpu}`] = !called;
      checks[`End keeps its place while it shows the call ended${cpu}`] = !moved;
      checks[`End stays readable while the call ends${cpu}`] = !faded;
      checks[`Mute stays put and looks off while the call ends${cpu}`] = !micMoved && !micLit;
      await page.__slowCpu(1);
      await wait(900);
      checks[`the call button is back${cpu}`] = !!call() && !end();
    }

    callIsOn();
    await wait(700);
    hangUps = 0;
    const frame = window.requestAnimationFrame;
    window.requestAnimationFrame = (draw) => frame(() => setTimeout(() => frame(draw), LATE_FRAME_MS));
    try {
      const { first } = await touchToChange(end()!, () => /^End(ing|ed)$/.test(end()?.textContent ?? ""), () => hangUps > 0);
      checks["End, frame drawn late, shows the result before the work starts"] = first;
    } finally {
      window.requestAnimationFrame = frame;
    }
    await wait(2500);
    checks["a hang-up behind a late frame still happens once"] = hangUps === 1;

    // Last: a real start mounts the call itself, which would clear the sample call above.
    for (const rate of [1, 6]) {
      const cpu = rate === 1 ? "" : `, CPU ${rate}x slower`;
      for (let i = 0; i < 50 && !call(); i++) await wait(100);
      await page.__slowCpu(rate);
      asked = false;
      fast(`Call${cpu}`, rate, await touchToChange(call()!, () => !call(), () => asked));
      await page.__slowCpu(1);
      await wait(500);
      checks[`a deliberate tap calls${cpu}`] = asked;
      store.getState().clearStartRequest();
      store.setState({ ending: null });
      await wait(300);
    }
  } finally {
    off();
    await page.__slowCpu(1);
    store.getState().setControls(null);
    store.setState({ ending: null });
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
