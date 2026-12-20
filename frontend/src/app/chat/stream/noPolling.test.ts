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
 *   - listeners on the stream's hello events (`app:sse-connected`,
 *     `app:bot-config-connected`); subscribe to `app:resync` instead.
 *
 * An allowlisted file is a UI timer (clocks, animation, audio), transport, or a
 * recorded exception, each with its reason. A stale entry fails too, so the
 * list only shrinks. Never allowlist a data refresh: add or reuse an event.
 */

const SRC = fileURLToPath(new URL("../../..", import.meta.url));

type Rule = "interval" | "refetchInterval" | "wakeListener" | "helloListener";

const ALLOW: Record<Rule, Record<string, string>> = {
  interval: {
    "app/(app)/(dashboard)/HomeTaskActivity.tsx": "UI clock: relative ages",
    "app/(app)/(dashboard)/repos/RepoScanProgress.tsx": "UI clock: scan elapsed time",
    "app/(app)/(dashboard)/tools/_components/FreshnessIndicator.tsx": "UI clock: 'updated N ago'",
    "app/(app)/(dashboard)/tools/approvals/page.tsx": "UI clock: relative times on the governance page",
    "app/useVoiceCallEngine.ts": "UI clock: voice call duration",
    "app/PerformanceOverlay.tsx": "UI: dev performance overlay sampling",
    "app/avatar/automationFrameloop.tsx": "animation: 1 fps avatar render clock in bot-driven browsers",
    "app/callAudioDiagnostics.ts": "audio: call-audio diagnostics sampler and report tick during a call",
    "app/chat/ActiveTurnTimer.tsx": "UI clock: turn elapsed time on the composer's Stop button",
    "app/chat/ComposerTurnStatus.tsx": "UI clock: current status's elapsed time in the composer's status chip",
    "app/chat/InFlightBubble.tsx": "UI: streaming render throttle",
    "app/chat/ToolCallHeaderStatus.tsx": "UI clock: tool call elapsed time",
    "app/chat/agentDock/FloatingAgentPill.tsx": "UI clock: agent elapsed time",
    "app/chat/responseAudio/bufferAudio.ts": "audio: saved-reply playback position tick while playing",
    "app/chat/status/CloudTurnStatus.tsx": "UI clock: cloud turn elapsed time",
    "app/chat/threads/SessionContinuityTranscript.tsx": "UI clock: relative ages",
    "app/chat/turns/useStreamElapsed.ts": "UI clock: stream elapsed time",
    "app/chat/useCacheCountdown.ts": "UI clock: prompt-cache countdown from the turn's recorded TTL",
    "app/chat/useManualSpeak.tsx": "audio: playback queue drain",
    "app/chat/useQuestionCountdown.ts": "UI clock: question countdown",
    "app/chat/useStreamingVoice.ts": "audio: streaming voice scheduler",
    "app/chat/useUnifiedEventStream.ts": "transport: the stream's idle watchdog, the owner of reconnect detection",
    "app/providers/ProviderHealthIndicator.tsx": "UI clock: relative ages",
    "app/setup/page.tsx": "exception: first-run setup renders before the app event stream exists (no user, no AppLayout); its readiness checks have no event source",
    "app/spotlight/useMinuteNow.ts": "UI clock: shared minute tick",
    "app/system/SystemStatusBanners.tsx": "UI clock: banner countdowns",
    "lib/htmlCard/document.ts": "UI: sandboxed card resize fallback when ResizeObserver is missing",
  },
  refetchInterval: {
    "app/tasks/taskContext/partialRetry.ts": "one bounded retry of a partial read, not a poll",
    "app/tasks/taskContext/useTaskConversationContext.ts": "one bounded retry of a partial read, not a poll",
  },
  wakeListener: {
    "app/(app)/(dashboard)/repos/api.ts": "transport: the workspace EventSource closes while hidden and reopens on return",
    "app/(app)/(dashboard)/tools/campus/CampusScene.tsx": "UI: pause the 3D scene while hidden",
    "app/AvatarViewer.tsx": "UI: pause avatar rendering while hidden",
    "app/NotificationCenterControl.tsx": "UI: visibility state for the bell",
    "app/chat/callPopout.ts": "UI: dock the call window the browser opened automatically when the tab returns",
    "app/chat/useChatUiStore.ts": "persistence: flush pending UI state to localStorage on hide",
    "app/chat/useUnifiedEventStream.ts": "the stream controller: the one owner of wake/online detection",
    "app/notifications/useNotificationExpiry.ts": "UI: expire local toasts after a throttled background spell",
    "app/useWakeLock.ts": "UI: re-acquire the screen wake lock on return",
    "lib/clientConsoleLog.ts": "diagnostics: flush the client log buffer on hide",
    "lib/htmlCard/HtmlCard.tsx": "UI: pause sandboxed card rendering while hidden",
    "lib/motion.ts": "UI: pause or cancel motion while hidden",
  },
  helloListener: {},
};

const PATTERNS: Record<Rule, RegExp> = {
  interval: /\bsetInterval\s*\(/,
  refetchInterval: /\brefetchInterval\b(?!\s*:\s*false\b)/,
  wakeListener: /addEventListener\(\s*["'](?:visibilitychange|focus|pageshow|online)["']/,
  helloListener: /addEventListener\(\s*["']app:(?:sse-connected|bot-config-connected)["']/,
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const files = sources(SRC).map((path) => ({ rel: relative(SRC, path).split("\\").join("/"), text: readFileSync(path, "utf8") }));

for (const rule of Object.keys(PATTERNS) as Rule[]) {
  test(`no new ${rule} outside the TASK-1184 allowlist`, () => {
    const hits = files.filter((file) => PATTERNS[rule].test(file.text)).map((file) => file.rel);
    const unexpected = hits.filter((rel) => !(rel in ALLOW[rule]));
    assert.deepEqual(unexpected, [],
      `${rule} found outside the allowlist. Data must refresh from server events plus app:resync `
      + "(app/chat/stream/appResync.ts), never a timer or a raw wake listener. A pure UI timer may be "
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
