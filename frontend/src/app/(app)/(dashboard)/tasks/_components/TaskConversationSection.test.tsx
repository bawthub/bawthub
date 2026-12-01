import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BotRecord } from "@/lib/useBots";
import type { BotColorPalette } from "@/lib/botColorUtils";
import type {
  TaskConversationContext,
  TaskConversationContextSession,
} from "@/app/tasks/taskContext/api";
import { splitClosedSessions, splitSessionsForDisplay, TaskConversationView } from "./TaskConversationSection";

const NULL_PALETTE: BotColorPalette | null = null;
const NOOP = () => {};

const bots: BotRecord[] = [
  { slug: "loopy", name: "Loopy", avatar: null },
  { slug: "snark", name: "Snark", avatar: null },
];

// BotAvatar unconditionally calls useQueryClient → every render must supply
// one, even when the view's props don't request bot data.
function withClient(node: ReactElement): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>{node}</QueryClientProvider>,
    );
  } finally {
    client.clear(); // rendered queries leave GC timers that hold the test process open
  }
}

function session(overrides: Partial<TaskConversationContextSession> & { sessionId: string }): TaskConversationContextSession {
  return {
    sessionId: overrides.sessionId,
    botId: overrides.botId ?? "loopy",
    isPrimary: overrides.isPrimary ?? false,
    linkedAt: overrides.linkedAt ?? "2026-08-02T10:00:00.000Z",
    lastUsedAt: overrides.lastUsedAt ?? "2026-08-02T11:00:00.000Z",
    turns: overrides.turns ?? [],
  };
}

function baseProps(context: TaskConversationContext | undefined) {
  return {
    context,
    isLoading: false,
    error: null,
    bots,
    paletteFor: () => NULL_PALETTE,
    onOpen: NOOP,
    onPromote: NOOP,
    primarySettingSessionId: null,
    canPromote: true,
  };
}

test("renders 'Loading' pill while the query is pending", () => {
  const html = withClient(
    <TaskConversationView {...baseProps(undefined)} isLoading />,
  );
  assert.match(html, /Loading/);
  assert.doesNotMatch(html, /No linked conversations yet/);
});

test("a closed task features the latest use, not an older primary; folds even one older conversation", () => {
  const old = session({ sessionId: "older-primary", isPrimary: true, lastUsedAt: "2026-08-02T11:00:00Z" });
  const latest = session({ sessionId: "newest-session", botId: "snark", lastUsedAt: "2026-08-03T11:00:00Z" });
  const sessions = [old, latest];
  const original = structuredClone(sessions);
  assert.deepEqual(splitClosedSessions(sessions), { shown: [latest], hidden: [old] });
  const html = withClient(<TaskConversationView {...baseProps({
    task: { shortId: "TASK-1492" }, sessions, continuationSessionId: old.sessionId, partial: false, failures: [],
  })} closedTask />);
  assert.match(html, /Latest conversation/);
  assert.match(html, /newest-session/);
  assert.match(html, /Older conversations: 1/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /older-primary|>Primary<|Continue here/);
  assert.deepEqual(sessions, original);
});

test("closed conversation selection handles empty, tied and invalid clocks without losing rows", () => {
  assert.deepEqual(splitClosedSessions([]), { shown: [], hidden: [] });
  const first = session({ sessionId: "one", isPrimary: true, lastUsedAt: "bad-date" });
  const second = session({ sessionId: "two", lastUsedAt: "bad-date" });
  assert.deepEqual(splitClosedSessions([first, second]), { shown: [first], hidden: [second] });
  assert.deepEqual(splitClosedSessions([first]), { shown: [first], hidden: [] });
});

test("renders the empty state when a task has zero linked sessions", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-704" },
        continuationSessionId: null,
        sessions: [],
        partial: false,
        failures: [],
      })}
    />,
  );
  assert.match(html, /No linked conversations yet/);
});

test("renders an error banner and no empty state when the query failed", () => {
  const html = withClient(
    <TaskConversationView {...baseProps(undefined)} error={new Error("boom")} />,
  );
  assert.match(html, /Failed to load conversations/);
  assert.match(html, /boom/);
  assert.doesNotMatch(html, /No linked conversations yet/);
});

test("primary session gets 'Open conversation'; peers get 'Continue here' + 'Make primary'", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-704" },
        continuationSessionId: "00000000-0000-4000-8000-000000000001",
        sessions: [
          session({ sessionId: "00000000-0000-4000-8000-000000000001", botId: "loopy", isPrimary: true }),
          session({ sessionId: "00000000-0000-4000-8000-000000000002", botId: "snark", isPrimary: false }),
        ],
        partial: false,
        failures: [],
      })}
    />,
  );
  assert.match(html, /Open conversation/);
  assert.match(html, /Continue here/);
  assert.match(html, /Make primary/);
  assert.match(html, /Primary/);
});

test("promote button is not shown for a session already flagged primary", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-704" },
        continuationSessionId: "00000000-0000-4000-8000-000000000001",
        sessions: [
          session({ sessionId: "00000000-0000-4000-8000-000000000001", isPrimary: true }),
        ],
        partial: false,
        failures: [],
      })}
    />,
  );
  assert.doesNotMatch(html, /Make primary/);
});

test("open button is disabled when the bot slug is not in the current catalog", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-704" },
        continuationSessionId: "00000000-0000-4000-8000-000000000001",
        sessions: [
          session({ sessionId: "00000000-0000-4000-8000-000000000001", botId: "retired-bot", isPrimary: true }),
        ],
        partial: false,
        failures: [],
      })}
    />,
  );
  assert.match(html, /disabled/);
  assert.match(html, /is not currently available/);
});

test("partial-context banner reports the aggregate affected turn count", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-704" },
        continuationSessionId: "00000000-0000-4000-8000-000000000001",
        sessions: [
          session({ sessionId: "00000000-0000-4000-8000-000000000001", isPrimary: true }),
        ],
        partial: true,
        failures: [
          { kind: "changed_files", message: "llm-bawt down", affectedTurns: 2 },
          { kind: "changed_files", message: "turn 404", affectedTurns: 1 },
        ],
      })}
    />,
  );
  assert.match(html, /Some conversation details didn&#x27;t load \(3 turns\)/);
  assert.doesNotMatch(html, /Retry/, "no Retry without a handler");
});

test("an assigned task with no linked conversation still opens the bot's chat (TASK-1616 F2 review)", () => {
  const empty: TaskConversationContext = {
    task: { shortId: "TASK-1622" }, continuationSessionId: null, sessions: [], partial: false, failures: [],
  };
  const html = withClient(<TaskConversationView {...baseProps(empty)} onOpenAssignedChat={NOOP} assignedBotName="Loopy" />);
  assert.match(html, /No linked conversations yet/);
  assert.match(html, /Open chat with Loopy/);

  const failed = withClient(<TaskConversationView {...baseProps(undefined)} error={new Error("boom")} onOpenAssignedChat={NOOP} assignedBotName="Loopy" />);
  assert.match(failed, /Open chat with Loopy/, "a failed load must not strand the user either");

  const linked = withClient(
    <TaskConversationView
      {...baseProps({ ...empty, sessions: [session({ sessionId: "00000000-0000-4000-8000-000000000001", isPrimary: true })] })}
      onOpenAssignedChat={NOOP}
      assignedBotName="Loopy"
    />,
  );
  assert.doesNotMatch(linked, /Open chat with Loopy/, "linked sessions carry their own Open buttons");
  assert.doesNotMatch(withClient(<TaskConversationView {...baseProps(empty)} />), /Open chat with/, "unassigned tasks get no chat action");
});

test("failed and partial loads offer Retry, disabled while it runs (TASK-1616 F5)", () => {
  const partial: TaskConversationContext = {
    task: { shortId: "TASK-704" },
    continuationSessionId: null,
    sessions: [session({ sessionId: "00000000-0000-4000-8000-000000000001", isPrimary: true })],
    partial: true,
    failures: [{ kind: "changed_files", message: "The operation was aborted due to timeout", affectedTurns: 1 }],
  };
  const partialHtml = withClient(<TaskConversationView {...baseProps(partial)} onRetry={NOOP} />);
  assert.match(partialHtml, /\(1 turn\)/);
  assert.match(partialHtml, /aria-label="Retry loading conversation details"/);

  const failed = withClient(<TaskConversationView {...baseProps(undefined)} error={new Error("boom")} onRetry={NOOP} />);
  assert.match(failed, /role="alert"/);
  assert.match(failed, /aria-label="Retry loading conversations"/);

  const running = withClient(<TaskConversationView {...baseProps(undefined)} error={new Error("boom")} onRetry={NOOP} retrying />);
  assert.match(running, /disabled=""[^>]*aria-label="Retry loading conversations"|aria-label="Retry loading conversations"[^>]*disabled=""/);
  assert.match(running, /Retrying…/);
});

test("canPromote=false hides the Make primary button even on peer sessions", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-704" },
        continuationSessionId: "00000000-0000-4000-8000-000000000001",
        sessions: [
          session({ sessionId: "00000000-0000-4000-8000-000000000001", isPrimary: true }),
          session({ sessionId: "00000000-0000-4000-8000-000000000002", isPrimary: false }),
        ],
        partial: false,
        failures: [],
      })}
      canPromote={false}
    />,
  );
  assert.doesNotMatch(html, /Make primary/);
});

// ── TASK-705: attach + unlink surface ─────────────────────────────

test("TASK-705: onAttach prop renders 'Attach conversation' button in section header", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-705" },
        continuationSessionId: null,
        sessions: [],
        partial: false,
        failures: [],
      })}
      onAttach={NOOP}
    />,
  );
  assert.match(html, /Attach conversation/);
});

test("TASK-705: no onAttach prop = no attach button (feature is opt-in)", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-705" },
        continuationSessionId: null,
        sessions: [],
        partial: false,
        failures: [],
      })}
    />,
  );
  assert.doesNotMatch(html, /Attach conversation/);
});

test("TASK-705: onUnlink prop renders per-row Unlink button with rose hover accent", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-705" },
        continuationSessionId: "00000000-0000-4000-8000-000000000001",
        sessions: [
          session({ sessionId: "00000000-0000-4000-8000-000000000001", isPrimary: true }),
        ],
        partial: false,
        failures: [],
      })}
      onUnlink={NOOP}
    />,
  );
  assert.match(html, /Unlink/);
  // Primary session gets a warn-flavored tooltip so unlinking that row is
  // clearly the destructive path (server auto-promotes another row).
  assert.match(html, /auto-promote another/);
});

test("TASK-705: unlink button hidden without the onUnlink prop", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-705" },
        continuationSessionId: "00000000-0000-4000-8000-000000000001",
        sessions: [
          session({ sessionId: "00000000-0000-4000-8000-000000000001", isPrimary: true }),
        ],
        partial: false,
        failures: [],
      })}
    />,
  );
  assert.doesNotMatch(html, /Unlink/);
});

test("TASK-705: unlinkingSessionId shows the spinner on the matching row's unlink button", () => {
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-705" },
        continuationSessionId: "00000000-0000-4000-8000-000000000001",
        sessions: [
          session({ sessionId: "00000000-0000-4000-8000-000000000001", isPrimary: true }),
          session({ sessionId: "00000000-0000-4000-8000-000000000002", isPrimary: false }),
        ],
        partial: false,
        failures: [],
      })}
      onUnlink={NOOP}
      unlinkingSessionId="00000000-0000-4000-8000-000000000002"
    />,
  );
  // Loader2's animate-spin class marks the in-flight row.
  assert.match(html, /animate-spin/);
});

// TASK-1616 F10: long session lists collapse to the primary and the latest few.
function manySessions(count: number): TaskConversationContextSession[] {
  // Server order: primary first, then most recently used.
  return Array.from({ length: count }, (_, i) => session({
    sessionId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    isPrimary: i === 0,
    lastUsedAt: new Date(Date.parse("2026-08-02T12:00:00.000Z") - i * 3_600_000).toISOString(),
  }));
}

test("splitSessionsForDisplay keeps the primary and continuation and the latest three (TASK-1616 F10)", () => {
  const sessions = manySessions(13);
  const { shown, hidden } = splitSessionsForDisplay(sessions, sessions[0].sessionId);
  assert.deepEqual(shown.map((s) => s.sessionId), sessions.slice(0, 4).map((s) => s.sessionId));
  assert.equal(hidden.length, 9);

  const continuation = sessions[10].sessionId;
  const withContinuation = splitSessionsForDisplay(sessions, continuation);
  assert.ok(withContinuation.shown.some((s) => s.sessionId === continuation), "the continuation target never hides");
  assert.equal(withContinuation.shown.length + withContinuation.hidden.length, 13);

  assert.equal(splitSessionsForDisplay(manySessions(5), null).hidden.length, 0, "one leftover row shows instead of a button");
  assert.equal(splitSessionsForDisplay(manySessions(6), null).hidden.length, 2);
});

test("a long list shows a 'Show N older' toggle and each row's last-used time (TASK-1616 F10)", () => {
  const sessions = manySessions(13);
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-1476" },
        continuationSessionId: sessions[0].sessionId,
        sessions,
        partial: false,
        failures: [],
      })}
      now={Date.parse("2026-08-02T12:30:00.000Z")}
    />,
  );
  assert.equal(html.match(/Make primary/g)?.length, 3, "primary plus three recent rows render");
  assert.match(html, /Show 9 older conversations/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /<time dateTime="2026-08-02T12:00:00.000Z"[^>]*>30m ago<\/time>/);
  assert.match(html, />3h ago</);
  assert.doesNotMatch(html, />4h ago</, "the fifth row is collapsed");
});

test("a short list renders every row with no toggle (TASK-1616 F10)", () => {
  const sessions = manySessions(5);
  const html = withClient(
    <TaskConversationView
      {...baseProps({
        task: { shortId: "TASK-1" },
        continuationSessionId: sessions[0].sessionId,
        sessions,
        partial: false,
        failures: [],
      })}
    />,
  );
  assert.equal(html.match(/Make primary/g)?.length, 4);
  assert.doesNotMatch(html, /older conversation/);
});
