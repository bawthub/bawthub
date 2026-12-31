// The bars stacked at the top (menu, page tabs, call row, jobs) leave no page
// showing between or beside them, and a chat without a call keeps its own strip.
// Run: node scripts/browser-checks/run.mjs flush-bars
import { emitAppEvent } from "@/lib/appEvents";
import { useVoiceCallControls, type VoiceCallControls } from "./voiceCallControls";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const el = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((node) => node.getBoundingClientRect().height > 0);
const near = (a: number, b: number, by = 0.6) => Math.abs(a - b) <= by;

const go = async (path: string) => {
  window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await wait(1200);
};
const setCall = (on: boolean) => {
  useVoiceCallControls.setState({
    controls: on ? {
      inCall: true, isStarting: false, botLabel: "Beta", callDuration: 65, isMuted: false, isPaused: false,
      conversationPhase: "listening", hangUp() {}, setMuted() {}, setPaused() {}, sendNow: () => true, callBot: "beta",
      sendText: () => true, cancelPending: () => true, startOver: () => true, stopTalking: () => true, micLevel: () => 0,
      voices: [], voiceId: null, setVoice() {}, speed: null, setSpeed() {}, switchBot() {}, async setSpeaker() { return true; },
    } as VoiceCallControls : null,
  });
  // An ended call stays on screen for a moment (TASK-4539); not what is checked here.
  useVoiceCallControls.setState({ ending: null });
};
let asOf = Date.now() + 1e6;
const setJobs = (on: boolean) => emitAppEvent("app:ops-jobs-live", {
  _type: "ops_jobs_live", as_of: ++asOf,
  jobs: on ? [{
    id: "flush-bars", operation: "bawthub.test-run", state: "running", args: {}, terminal: false,
    submitted_at: new Date().toISOString(), finished_at: null, exit_code: null, error_text: null, caller: { bot_id: "alpha" },
  }] : [],
});

/** What is wrong with the stack, or nothing. */
function gaps(): string[] {
  const root = getComputedStyle(document.documentElement);
  const left = Number.parseFloat(root.getPropertyValue("--workspace-route-pane-left")) || 0;
  const right = window.innerWidth - (Number.parseFloat(root.getPropertyValue("--app-bot-rail-width")) || 0);
  const bars = ([
    ["menu", el(".app-primary-nav")], ["call", el(".call-bar-row")],
    ["tabs", el("#secondary-nav-portal nav")], ["jobs", el("[data-ops-jobs-strip]")],
  ] as const).flatMap(([name, node]) => node ? [{ name, node, box: node.getBoundingClientRect() }] : []);
  const found: string[] = [];
  bars.forEach(({ name, node, box }, index) => {
    const above = bars[index - 1];
    if (above && !(box.top <= above.box.bottom + 0.01 && near(box.top, above.box.bottom, 1.1))) found.push(`${name} starts at ${box.top}, ${above.name} ends at ${above.box.bottom}`);
    if (!near(box.left, left) || box.right < right - 0.6) found.push(`${name} spans ${box.left}-${box.right}, not ${left}-${right}`);
    if (name !== "call" && name !== "jobs") return;
    const style = getComputedStyle(node);
    if (style.borderRadius !== "0px" || !/^rgb\(/.test(style.backgroundColor)) found.push(`${name} is not a solid square band`);
    const button = node.querySelector(":scope button[aria-expanded]");
    if (name === "jobs" && button && !near(button.getBoundingClientRect().right, box.right)) found.push("the jobs colour stops short of its edge");
  });
  return found;
}

export async function verifyFlushBars() {
  const checks: Record<string, boolean> = {};
  const root = document.documentElement;
  const wide = window.innerWidth >= 1024;
  const stacked = (name: string, call: boolean, jobs: boolean) => {
    const problems = gaps();
    checks[`${name}: ${problems.join("; ") || "no gap"}`] = !problems.length;
    checks[`${name}: the bars it needs are up`] = !!el("[data-ops-jobs-strip]") === jobs && !!el(".call-bar") === call;
  };
  const show = async (call: boolean, jobs: boolean) => { setCall(call); setJobs(jobs); await wait(400); };
  try {
    // The bot strip, minimized over the right end of the rows.
    const press = async (name: RegExp) => { [...document.querySelectorAll<HTMLElement>("button[aria-label]")].find((b) => name.test(b.ariaLabel ?? ""))?.click(); await wait(500); };
    await go("/chat/alpha");
    await press(/^show controls/i);
    await press(/^collapse bot list/i);
    root.style.setProperty("--workspace-route-pane-left", `${wide ? window.innerWidth - 884 : 0}px`);
    await show(true, true);
    checks["the bot strip is minimized over the bars"] = root.hasAttribute("data-bot-strip");
    stacked("under the minimized bot strip", true, true);
    await press(/^expand bot list/i);
    checks["the bot rail is open"] = !root.hasAttribute("data-bot-strip") && Number.parseFloat(getComputedStyle(root).getPropertyValue("--app-bot-rail-width")) > 0;
    stacked("beside the open bot rail", true, true);

    // A folded menu leaves its reopen tab in the corner, which the open jobs list must not cover.
    // Zero tab height stands in for a page with no tabs of its own, like Home, which needs more sample data.
    root.style.setProperty("--workspace-route-pane-left", "0px");
    await go("/tasks/board");
    await show(false, true);
    if (wide) {
      await press(/^hide navigation/i);
      const tabs = root.style.getPropertyValue("--app-secondary-nav-height");
      root.style.setProperty("--app-secondary-nav-height", "0px");
      const tab = () => {
        const { left, top, width, height } = el("button[aria-label='Show navigation']")!.getBoundingClientRect();
        return !!document.elementFromPoint(left + width / 2, top + height / 2)?.closest("[aria-label='Show navigation']");
      };
      checks["with the menu folded its tab can be pressed"] = tab();
      await press(/^show ops jobs/i);
      checks["and still can with the jobs list open"] = !!el("[data-ops-jobs-strip][data-expanded]") && tab();
      await press(/^hide ops jobs/i);
      root.style.setProperty("--app-secondary-nav-height", tabs);
      await press(/^show navigation/i);
    }

    for (const path of ["/tasks/board", "/ops", "/chat/alpha"]) {
      await go(path);
      for (const pane of wide ? [0, window.innerWidth - 884] : [0]) {
        root.style.setProperty("--workspace-route-pane-left", `${pane}px`);
        const at = `${path}${pane ? " in an 884px split pane" : ""}`;
        for (const [call, jobs] of [[true, true], [true, false], [false, true], [false, false]] as const) {
          await show(call, jobs);
          const row = !!el(".call-bar-row");
          if (call) checks[`${at}: the call is ${wide && !pane ? "in the menu" : "a row"}`] = row === !(wide && !pane);
          if (path !== "/chat/alpha" || row) stacked(`${at}, call ${call}, jobs ${jobs}`, call, jobs);
          else if (jobs) {
            const raised = getComputedStyle(el("[data-ops-jobs-strip] button")!, "::before");
            checks[`${at}: with no call row the chat's jobs strip stays as it was`] = raised.borderBottomLeftRadius === "10px" && raised.left === "8px" && raised.bottom === "2px";
          }
          if (row) {
            const bar = el(".call-bar-row")!.getBoundingClientRect();
            const end = el(".call-bar-row [data-testid=call-end]")!.getBoundingClientRect();
            const hit = document.elementFromPoint(end.left + end.width / 2, end.top + end.height / 2);
            checks[`${at}: End can be pressed`] = end.right <= bar.right && !!hit?.closest("[data-testid=call-end]");
          }
        }
      }
    }
  } finally {
    setCall(false);
    setJobs(false);
    root.style.setProperty("--workspace-route-pane-left", "0px");
    await go("/chat/alpha");
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
