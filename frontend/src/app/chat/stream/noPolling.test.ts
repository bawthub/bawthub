import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * TASK-1184 ratchet: data refreshes from events, never from timers.
 *
 * The stream controller (useUnifiedEventStream) owns wake, network and
 * reconnect detection and emits one `app:resync`. Features refresh from their
 * live events plus that signal. This test rejects, outside the allowlist below:
 *   - `refetchInterval` with anything but `false`,
 *   - `setInterval(`,
 *   - raw `visibilitychange` / `focus` / `pageshow` / `online` listeners,
 *   - TASK-3691: timer schedules that re-read data, which slipped past the
 *     `setInterval` rule (a 0/3/10/30/75/150s re-fetch array survived for
 *     months): a `setTimeout` whose inline callback fetches, refetches or
 *     invalidates, and a numeric delay schedule in a file that uses
 *     `setTimeout` however it is passed in.
 *
 * An allowlisted file is a UI timer (clocks, animation, audio), transport, or a
 * recorded exception, each with its reason. A stale entry fails too, so the
 * list only shrinks. Never allowlist a data refresh: add or reuse an event.
 */

const SRC = fileURLToPath(new URL("../../..", import.meta.url));

type Rule = "interval" | "refetchInterval" | "wakeListener" | "timedRead" | "delaySchedule";

const ALLOW: Record<Rule, Record<string, string>> = {
  interval: {
    "app/(app)/(dashboard)/repos/RepoScanProgress.tsx": "UI clock: scan elapsed time",
    "app/(app)/(dashboard)/tools/_components/FreshnessIndicator.tsx": "UI clock: 'updated N ago'",
    "app/(app)/(dashboard)/tools/approvals/page.tsx": "UI clock: relative times on the governance page",
    "app/useVoiceCallEngine.ts": "UI clock: voice call duration",
    "app/PerformanceOverlay.tsx": "UI: dev performance overlay sampling",
    "app/avatar/automationFrameloop.tsx": "animation: 1 fps avatar render clock in bot-driven browsers",
    "app/audioWorklet.browser.ts": "audio: a browser check's sound-level meter while a test tone plays; reads no data",
    "app/callAudioDiagnostics.ts": "audio: call-audio diagnostics level sampler and silence check during a call",
    "app/nativeShell/handsFree.ts": "audio: counts the seconds a starting call waits for the phone mic's first sound; reads no data",
    "app/micSignal.ts":"audio: checks whether the open mic delivers sound, during a call or a mic test",
    "app/chat/ActiveTurnTimer.tsx": "UI clock: turn elapsed time on the composer's Stop button",
    "app/chat/ComposerTurnStatus.tsx": "UI clock: current status's elapsed time in the composer's status chip",
    "app/chat/InFlightBubble.tsx": "UI: streaming render throttle",
    "app/chat/activity/useRunElapsed.ts": "UI clock: running time of a tool card or a background job row",
    "lib/useNow.ts": "UI clock: elapsed and remaining seconds",
    "app/chat/responseAudio/bufferAudio.ts": "audio: saved-reply playback position tick while playing",
    "app/chat/status/CloudTurnStatus.tsx": "UI clock: cloud turn elapsed time",
    "app/chat/threads/SessionContinuityTranscript.tsx": "UI clock: relative ages",
    "app/chat/turns/useStreamElapsed.ts": "UI clock: stream elapsed time",
    "app/chat/useCacheCountdown.ts": "UI clock: prompt-cache countdown from the turn's recorded TTL",
    "app/chat/useManualSpeak.tsx": "audio: playback queue drain",
    "app/chat/useQuestionCountdown.ts": "UI clock: question countdown",
    "app/chat/useStreamingVoice.ts": "audio: streaming voice scheduler",
    "app/chat/useUnifiedEventStream.ts": "transport: the stream's idle watchdog, the owner of reconnect detection",
    "app/setup/useInstallStatus.ts": "exception: first-run setup renders before the app event stream exists (no user, no AppLayout); its readiness checks have no event source",
    "app/system/SystemStatusBanners.tsx": "UI clock: banner countdowns",
    "lib/useMinuteNow.ts": "UI clock: shared minute tick",
    "lib/htmlCard/document.ts": "UI: sandboxed card resize fallback when ResizeObserver is missing",
  },
  refetchInterval: {
    "app/tasks/taskContext/partialRetry.ts": "one bounded retry of a partial read, not a poll",
    "app/tasks/taskContext/useTaskConversationContext.ts": "one bounded retry of a partial read, not a poll",
  },
  wakeListener: {
    "app/(app)/(dashboard)/playground/frameBridge.ts": "UI: inside a Playground page's own frame, holds a focus that comes mid-press until the click lands; reads no data",
    "app/(app)/(dashboard)/repos/api.ts": "transport: the workspace EventSource closes while hidden and reopens on return",
    "app/(app)/(dashboard)/tools/campus/CampusScene.tsx": "UI: pause the 3D scene while hidden",
    "app/AvatarViewer.tsx": "UI: pause avatar rendering while hidden",
    "app/NotificationCenterControl.tsx": "UI: visibility state for the bell",
    "app/avatar/loadGuard.ts": "persistence: a model load is only marked as running while the page is on screen",
    "lib/useSecretReveal.ts": "UI: drop a shown password when the tab is hidden",
    "app/chat/callPopout.ts": "UI: dock the call window the browser opened automatically when the tab returns",
    "app/chat/useChatUiStore.ts": "persistence: flush pending UI state to localStorage on hide",
    "app/chat/useUnifiedEventStream.ts": "the stream controller: the one owner of wake/online detection",
    "app/dictation/ComposerDictationButton.tsx": "UI: a dictation about to send by itself stays a draft once nobody can see its countdown",
    "app/notifications/useNotificationExpiry.ts": "UI: expire local toasts after a throttled background spell",
    "app/useWakeLock.ts": "UI: re-acquire the screen wake lock on return",
    "lib/clientConsoleLog.ts": "diagnostics: flush the client log buffer on hide",
    "lib/htmlCard/HtmlCard.tsx": "UI: pause sandboxed card rendering while hidden",
    "lib/ui/keyboardFocusRelease.ts": "UI: Android brings the keyboard back a moment after the page",
    "lib/motion.ts": "UI: pause or cancel motion while hidden",
    "lib/ui/visibleViewport.ts": "UI: an iPhone can leave out the bar above the keyboard after a return",
  },
  timedRead: {
    "app/AnimationTriggersAdmin.tsx": "debounce: saves an edit after typing stops (a write, not a read)",
    "app/chat/keyDiagnostics.ts": "diagnostics: batches debug lines and posts them to the log (a write, not a read)",
    "app/chat/viewport/submitViewportTrace.ts": "diagnostics: posts one submit trace to the log when it ends (a write, not a read)",
    "app/chat/threads/useThreadSearch.ts": "debounce: searches after typing stops, once per query",
    "lib/systemFreezeApi.ts": "one read at a freeze's server-set expiry, not a poll",
  },
  delaySchedule: {
    "lib/staleChunkRecovery.ts": "exception: after a failed code-chunk load, probes whether a new build is up before reloading the page; the app stream may be part of what broke",
    "app/callReconnect.ts": "transport: redials a running call's dropped voice socket for up to 30 s; reads no data",
  },
};

const DATA_READ = /\bfetch\s*\(|\brefetch\w*\s*\(|\binvalidateQueries\b|\brefetchQueries\b/;
const LONG_DELAY = String.raw`(?:\d{4,}|\d{1,3}(?:_\d{3})+)`;
const DELAY_ARRAY = new RegExp(String.raw`\[\s*(?:[\d_]+\s*,\s*)*${LONG_DELAY}\s*,\s*(?:[\d_]+\s*,\s*)*${LONG_DELAY}[\s,\d_]*\]`);

/** The argument text of the call whose "(" is at `open`. */
function callArgs(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  return "";
}

/** The body of a function named `name` (declaration or `const name = …`), or "". */
function namedBody(text: string, name: string): string {
  const decl = new RegExp(String.raw`(?:\bfunction\s+${name}\s*\(|\b(?:const|let|var)\s+${name}\s*=)`).exec(text);
  if (!decl) return "";
  const open = text.indexOf("{", decl.index);
  if (open < 0) return "";
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(open + 1, i);
  }
  return "";
}

/** A timer callback reads data: inline, or (Codex TASK-3691) a named callback
 *  such as a self re-arming `function poll() { refetch(); setTimeout(poll, 3000); }`. */
function timerReads(text: string, args: string): boolean {
  if (DATA_READ.test(args)) return true;
  const named = /^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(args);
  return !!named && DATA_READ.test(namedBody(text, named[1]));
}

const MATCHERS: Partial<Record<Rule, (text: string) => boolean>> = {
  timedRead: (text) => [...text.matchAll(/\bsetTimeout\s*\(/g)]
    .some((m) => timerReads(text, callArgs(text, (m.index ?? 0) + m[0].length - 1))),
  delaySchedule: (text) => /\bsetTimeout\b/.test(text) && DELAY_ARRAY.test(text),
};

const PATTERNS: Record<Exclude<Rule, "timedRead" | "delaySchedule">, RegExp> = {
  interval: /\bsetInterval\s*\(/,
  refetchInterval: /\brefetchInterval\b(?!\s*:\s*false\b)/,
  wakeListener: /addEventListener\(\s*["'](?:visibilitychange|focus|pageshow|online)["']/,
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const files = sources(SRC).map((path) => ({ rel: relative(SRC, path).split("\\").join("/"), text: readFileSync(path, "utf8") }));

const matches = (rule: Rule, text: string): boolean =>
  MATCHERS[rule]?.(text) ?? (PATTERNS as Record<Rule, RegExp>)[rule].test(text);

test("delay schedules and timed reads are detected however the timer is passed", () => {
  assert.ok(MATCHERS.delaySchedule!("const D = [0, 3_000, 10_000, 30_000]; run(scheduleTimer = setTimeout);"));
  assert.ok(MATCHERS.timedRead!("window.setTimeout(() => { void fetch('/api/x'); }, 500);"));
  assert.ok(!MATCHERS.timedRead!("setTimeout(() => setOpen(false), 500); fetch('/api/x');"));
  assert.ok(MATCHERS.timedRead!("function poll() { void query.refetch(); timer = setTimeout(poll, 3000); }"));
  assert.ok(MATCHERS.timedRead!("const tick = () => { invalidateQueries(); }; setTimeout(tick, 3000);"));
  assert.ok(!MATCHERS.timedRead!("function close() { setOpen(false); } setTimeout(close, 300); fetch('/api/x');"));
});

for (const rule of Object.keys(ALLOW) as Rule[]) {
  test(`no new ${rule} outside the TASK-1184 allowlist`, () => {
    const hits = files.filter((file) => matches(rule, file.text)).map((file) => file.rel);
    const unexpected = hits.filter((rel) => !(rel in ALLOW[rule]));
    assert.deepEqual(unexpected, [],
      `${rule} found outside the allowlist. Data must refresh from server events plus app:resync `
      + "(lib/appResync.ts), never a timer or a raw wake listener. A pure UI timer may be "
      + "allowlisted with its reason.");
    const stale = Object.keys(ALLOW[rule]).filter((rel) => !hits.includes(rel));
    assert.deepEqual(stale, [], `${rule} allowlist entries no longer needed; remove them`);
  });
}

test("every allowlist entry states its reason", () => {
  for (const entries of Object.values(ALLOW)) {
    for (const [rel, reason] of Object.entries(entries)) assert.ok(reason.trim().length > 8, rel);
  }
});
