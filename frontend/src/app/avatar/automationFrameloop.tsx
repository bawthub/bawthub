import { useEffect } from "react";
import { useThree } from "@react-three/fiber";

/**
 * TASK-3617: bot-driven browsers (Playwright sets navigator.webdriver) render
 * WebGL in software, where one avatar frame takes ~0.5 s of CPU. A continuous
 * render loop then keeps the page permanently busy, so screenshots and
 * page.evaluate time out. Under automation the Canvas runs on demand and this
 * asks for one frame per second: animation stays time-based, so a capture
 * still shows the current pose, and the page has idle time to answer.
 */
// playwright-mcp hides navigator.webdriver, so the bawthub-automation=1
// cookie (TASK-3314) that marks bot-driven browsers is checked too.
export const isAutomatedBrowser = (): boolean =>
  (typeof navigator !== "undefined" && navigator.webdriver === true)
  || (typeof document !== "undefined" && /(?:^|;\s*)bawthub-automation=1(?:;|$)/.test(document.cookie));

export const AUTOMATION_FRAME_MS = 1000;

export function AutomationFrameTicker() {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    // Animation-clock exception (see noPolling allowlist): drives rendering only.
    const id = window.setInterval(() => invalidate(), AUTOMATION_FRAME_MS);
    invalidate();
    return () => window.clearInterval(id);
  }, [invalidate]);
  return null;
}
