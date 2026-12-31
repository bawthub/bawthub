"use client";

/**
 * TASK-704: task detail "Conversations" section.
 *
 * Thin container over `useTaskConversationContext(taskRef)` plus the pure
 * `TaskConversationView` renderer, so this section stays testable without
 * spinning up a QueryClient. Business logic (fetching, promoting) lives in
 * the container; layout/state visualization lives in the view — TaskDetailView
 * composes only, per task spec.
 */

import { confirmAction } from "@/lib/ui/confirmAction";
import type { TaskConversationContext, TaskConversationContextSession } from "@/lib/wire/tasks";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Link as LinkIcon, Loader2, MessagesSquare, Star, StarOff, Unlink2 } from "lucide-react";
import { useRouter } from "@/lib/routing";
import { asBotSlug, type BotSlug } from "@/lib/botSlug";
import { useBots } from "@/lib/useBots";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette, type BotColorPalette } from "@/lib/botColorUtils";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import type { BotRecord } from "@/lib/useBots";
import {
  useSetTaskPrimarySession,
  useTaskConversationContext,
  useUnlinkTaskConversationSession,
} from "@/app/tasks/taskContext/useTaskConversationContext";
import LinkToTaskModal from "@/app/tasks/link/LinkToTaskModal";
import { timeAgo } from "@/lib/dates";
import RetryButton from "./RetryButton";
import TaskHistoryDisclosure from "./TaskHistoryDisclosure";
import { Notice } from "@/lib/ui/Notice";

const SECTION_LABEL = "text-caption font-semibold uppercase tracking-[0.14em] text-white/55";

function shortSession(sessionId: string): string {
  return sessionId.length > 12 ? `${sessionId.slice(0, 8)}…${sessionId.slice(-4)}` : sessionId;
}

/** Rows shown besides the primary/continuation before the rest collapse. */
const RECENT_SESSIONS_SHOWN = 3;

/**
 * Splits sessions into the rows shown up front and the ones behind "Show N
 * more" (TASK-1616 F10). The server already orders them primary first, then
 * most recently used, so this keeps that order: the primary and continuation
 * sessions always show, then the next RECENT_SESSIONS_SHOWN. A lone leftover
 * is shown too, because a button would take the same space as the row.
 */
export function splitSessionsForDisplay(
  sessions: readonly TaskConversationContextSession[],
  continuationSessionId: string | null,
  recentShown = RECENT_SESSIONS_SHOWN,
): { shown: TaskConversationContextSession[]; hidden: TaskConversationContextSession[] } {
  const shown: TaskConversationContextSession[] = [];
  const hidden: TaskConversationContextSession[] = [];
  let recent = 0;
  for (const session of sessions) {
    if (session.isPrimary || session.sessionId === continuationSessionId) {
      shown.push(session);
    } else if (recent < recentShown) {
      shown.push(session);
      recent += 1;
    } else {
      hidden.push(session);
    }
  }
  if (hidden.length <= 1) return { shown: [...sessions], hidden: [] };
  return { shown, hidden };
}

/** Primary is a routing choice, not a clock: closed tasks feature the newest use. */
export function splitClosedSessions(sessions: readonly TaskConversationContextSession[]): {
  shown: TaskConversationContextSession[]; hidden: TaskConversationContextSession[];
} {
  const usedAt = (session: TaskConversationContextSession) =>
    Date.parse(session.lastUsedAt) || Date.parse(session.linkedAt) || 0;
  const latest = sessions.reduce<TaskConversationContextSession | null>(
    (best, session) => !best || usedAt(session) > usedAt(best) ? session : best, null,
  );
  return {
    shown: latest ? [latest] : [],
    hidden: sessions.filter((session) => session !== latest),
  };
}

function turnSummary(session: TaskConversationContextSession): string {
  const total = session.turns.length;
  if (total === 0) return "No linked turns yet";
  const withChanges = session.turns.filter((t) => t.changedFilesStatus === "available").length;
  return withChanges === 0
    ? `${total} linked turn${total === 1 ? "" : "s"}`
    : `${total} linked turn${total === 1 ? "" : "s"} · ${withChanges} with changes`;
}

export interface BotMeta {
  name: string;
  avatar: string | null;
  slug: BotSlug | null;
  palette: BotColorPalette | null;
}

function botMetaFor(
  botId: string,
  bots: readonly BotRecord[],
  paletteFor: (botId: string) => BotColorPalette | null,
): BotMeta {
  const record = bots.find((b) => b.slug === botId) ?? null;
  return {
    name: record?.name ?? botId,
    avatar: record?.avatar ?? null,
    slug: asBotSlug(botId, bots),
    palette: paletteFor(botId),
  };
}

interface SessionRowProps {
  session: TaskConversationContextSession;
  meta: BotMeta;
  isContinuation: boolean;
  isPrimaryPending: boolean;
  isUnlinkPending: boolean;
  canPromote: boolean;
  onOpen: (session: TaskConversationContextSession, meta: BotMeta) => void;
  onPromote: (sessionId: string) => void;
  onUnlink?: (session: TaskConversationContextSession) => void;
  now: number;
}

function SessionRow({
  session,
  meta,
  isContinuation,
  isPrimaryPending,
  isUnlinkPending,
  canPromote,
  onOpen,
  onPromote,
  onUnlink,
  now,
}: SessionRowProps) {
  const openLabel = isContinuation ? "Open conversation" : "Continue here";
  const lastUsed = timeAgo(session.lastUsedAt, now, { dateAfterWeek: true });
  const canOpen = Boolean(meta.slug);
  return (
    // Container query (not viewport): the row lives in a modal/drawer whose
    // width is independent of the screen. Narrow → actions drop to their own
    // row so they never crush or overlap the identity text.
    <div
      className={`@container/session rounded-xl border px-3 py-2 ${
        session.isPrimary
          ? "border-emerald-300/25 bg-emerald-500/[0.06]"
          : "border-white/8 bg-white/[0.02]"
      }`}
    >
      <div className="flex flex-col gap-2 @md/session:flex-row @md/session:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <BotAvatar avatar={meta.avatar} palette={meta.palette} size="sm" />
          <div className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="flex flex-wrap items-center gap-1.5 text-caption font-medium text-white/90">
              <span className="truncate">{meta.name}</span>
              {session.isPrimary && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300/30 bg-emerald-500/10 px-1.5 py-[1px] text-caption font-semibold uppercase tracking-wider text-emerald-200">
                  <Star aria-hidden="true" className="h-2.5 w-2.5" /> Primary
                </span>
              )}
            </span>
            <span className="mt-0.5 text-caption text-white/60">
              {lastUsed && (
                <>
                  <time dateTime={session.lastUsedAt} title={`Last used ${new Date(session.lastUsedAt).toLocaleString()}`}>
                    {lastUsed}
                  </time>
                  {" · "}
                </>
              )}
              {turnSummary(session)}
              {" · "}
              <span className="font-mono text-caption text-white/50" title={session.sessionId}>
                {shortSession(session.sessionId)}
              </span>
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 @md/session:shrink-0 @md/session:flex-nowrap">
          <button
            type="button"
            onClick={() => onOpen(session, meta)}
            disabled={!canOpen}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-sky-300/25 bg-sky-500/10 px-3 text-caption font-semibold text-sky-200 transition hover:border-sky-300/45 hover:bg-sky-500/20 hover:text-sky-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:cursor-not-allowed disabled:opacity-40"
            title={canOpen ? openLabel : `Bot "${session.botId}" is not currently available`}
          >
            <MessagesSquare className="h-3.5 w-3.5" />
            {openLabel}
          </button>
          {!session.isPrimary && canPromote && (
            <button
              type="button"
              onClick={() => onPromote(session.sessionId)}
              disabled={isPrimaryPending}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/10 px-3 text-caption text-white/60 transition hover:border-white/25 hover:bg-white/[0.05] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:cursor-not-allowed disabled:opacity-50"
              title="Promote to primary conversation"
            >
              {isPrimaryPending ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <StarOff className="h-3 w-3" />
              )}
              Make primary
            </button>
          )}
          {onUnlink && (
            <button
              type="button"
              onClick={() => onUnlink(session)}
              disabled={isUnlinkPending}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/10 px-3 text-caption text-white/60 transition hover:border-rose-300/40 hover:bg-rose-500/10 hover:text-rose-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300/60 disabled:cursor-not-allowed disabled:opacity-50"
              title={
                session.isPrimary
                  ? "Unlink this primary conversation (server will auto-promote another)"
                  : "Unlink this conversation from the task"
              }
              aria-label="Unlink conversation"
            >
              {isUnlinkPending ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Unlink2 className="h-3 w-3" />
              )}
              Unlink
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface TaskConversationViewProps {
  context: TaskConversationContext | undefined;
  isLoading: boolean;
  error: Error | null;
  /** A failed Make primary / Unlink, shown until the next attempt. */
  actionError?: string | null;
  bots: readonly BotRecord[];
  paletteFor: (botId: string) => BotColorPalette | null;
  onOpen: (session: TaskConversationContextSession, meta: BotMeta) => void;
  onPromote: (sessionId: string) => void;
  /** TASK-705: optional unlink action. Omit to hide the button entirely. */
  onUnlink?: (session: TaskConversationContextSession) => void;
  /** TASK-705: optional attach action. Omit to hide the header attach button. */
  onAttach?: () => void;
  primarySettingSessionId: string | null;
  unlinkingSessionId?: string | null;
  canPromote: boolean;
  /** TASK-1616 F5: re-fetch after a failed or partial load. Omit to hide Retry. */
  onRetry?: () => void;
  retrying?: boolean;
  /** Opens the assigned bot's chat; offered only when no conversation is linked. */
  onOpenAssignedChat?: () => void;
  assignedBotName?: string;
  /** Clock for the rows' relative "last used" times; tests pin it. */
  now?: number;
  closedTask?: boolean;
}

export function TaskConversationView({
  context,
  isLoading,
  error,
  actionError = null,
  bots,
  paletteFor,
  onOpen,
  onPromote,
  onUnlink,
  onAttach,
  primarySettingSessionId,
  unlinkingSessionId,
  canPromote,
  onRetry,
  retrying = false,
  onOpenAssignedChat,
  assignedBotName,
  now,
  closedTask = false,
}: TaskConversationViewProps) {
  const affectedTurns = context?.failures.reduce((sum, f) => sum + f.affectedTurns, 0) ?? 0;
  const [showAll, setShowAll] = useState(false);
  const listId = useId();
  const headingId = useId();
  // Read once per mount: render must stay pure, and the popup is short-lived.
  const [mountedAt] = useState(() => Date.now());
  const renderNow = now ?? mountedAt;
  const split = closedTask ? splitClosedSessions(context?.sessions ?? []) :
    splitSessionsForDisplay(context?.sessions ?? [], context?.continuationSessionId ?? null);
  const renderSession = (session: TaskConversationContextSession) => (
    <SessionRow
      key={session.sessionId}
      session={session}
      meta={botMetaFor(session.botId, bots, paletteFor)}
      isContinuation={closedTask || context?.continuationSessionId === session.sessionId}
      isPrimaryPending={primarySettingSessionId === session.sessionId}
      isUnlinkPending={unlinkingSessionId === session.sessionId}
      canPromote={canPromote}
      onOpen={onOpen}
      onPromote={onPromote}
      onUnlink={onUnlink}
      now={renderNow}
    />
  );
  return (
    <section data-task-jump={context?.sessions.length ? "Conversations" : undefined} data-jump-count={context?.sessions.length} aria-labelledby={headingId}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span id={headingId} className={SECTION_LABEL}>{closedTask ? "Latest conversation" : "Conversations"}</span>
        <div className="flex items-center gap-2">
          {onAttach && (
            <button
              type="button"
              onClick={onAttach}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-cyan-300/25 bg-cyan-500/[0.08] px-3 text-caption font-semibold text-cyan-200 transition hover:border-cyan-300/45 hover:bg-cyan-500/[0.16] hover:text-cyan-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
              title="Attach an existing conversation to this task"
            >
              <LinkIcon className="h-3 w-3" /> Attach conversation
            </button>
          )}
          {isLoading && (
            <span className="inline-flex items-center gap-1 text-caption text-white/50">
              <Loader2 className="h-3 w-3 animate-spin" /> Loading
            </span>
          )}
        </div>
      </div>
      {error && !isLoading && (
        <Notice tone="error" size="sm" action={onRetry && <RetryButton onRetry={onRetry} retrying={retrying} label="Retry loading conversations" />}>Failed to load conversations: {error.message}</Notice>
      )}
      {actionError && (
        <Notice tone="error" size="sm">
          {actionError}
        </Notice>
      )}
      {!error && !isLoading && (!context || context.sessions.length === 0) && (
        <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-3 py-4 text-center text-caption italic text-white/50">
          No linked conversations yet
        </div>
      )}
      {/* Without a linked conversation, the assigned bot's chat is the only way in (F2 review). */}
      {onOpenAssignedChat && !isLoading && (error || !context || context.sessions.length === 0) && (
        <button
          type="button"
          onClick={onOpenAssignedChat}
          className="mt-1.5 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-caption font-medium text-blue-200 transition-colors hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/70 motion-reduce:transition-none"
        >
          <MessagesSquare className="h-3.5 w-3.5" aria-hidden /> Open chat with {assignedBotName}
        </button>
      )}
      {context && context.sessions.length > 0 && (
        <>
          <div id={listId} className="space-y-1.5">
            {(!closedTask && showAll ? context.sessions : split.shown).map(renderSession)}
          </div>
          {closedTask && split.hidden.length > 0 && (
            <div className="mt-2">
              <TaskHistoryDisclosure label={`Older conversations: ${split.hidden.length}`}>
                <div className="space-y-2">{split.hidden.map(renderSession)}</div>
              </TaskHistoryDisclosure>
            </div>
          )}
          {!closedTask && split.hidden.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAll((value) => !value)}
              aria-expanded={showAll}
              aria-controls={listId}
              className="mt-1.5 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-caption font-medium text-white/70 transition-colors hover:bg-white/[0.06] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 motion-reduce:transition-none"
            >
              {showAll ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
              {showAll
                ? "Show fewer"
                : `Show ${split.hidden.length} older conversation${split.hidden.length === 1 ? "" : "s"}`}
            </button>
          )}
        </>
      )}
      {context?.partial && context.failures.length > 0 && !isLoading && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 text-caption text-amber-300/80">
          <span className="py-1">
            Some conversation details didn't load ({affectedTurns} turn{affectedTurns === 1 ? "" : "s"}).
          </span>
          {onRetry && <RetryButton onRetry={onRetry} retrying={retrying} label="Retry loading conversation details" />}
        </div>
      )}
    </section>
  );
}

/**
 * Container — wires the pure view to the query hook, bot catalog, and router.
 * TaskDetailView renders only this; the pure view is exported for tests.
 */
export default function TaskConversationSection({ taskRef, editable = true, onInterrupted, assignedBotId, onOpenAssignedChat, closedTask = false }: {
  taskRef: string;
  /** False leaves the conversations to read and open, without attach, unlink or make primary. */
  editable?: boolean;
  /** An open question was withdrawn before the user answered it. */
  onInterrupted?: () => void;
  assignedBotId?: string | null;
  onOpenAssignedChat?: () => void;
  closedTask?: boolean;
}) {
  const query = useTaskConversationContext(taskRef);
  const promoteMutation = useSetTaskPrimarySession(taskRef);
  const unlinkMutation = useUnlinkTaskConversationSession(taskRef);
  const { bots } = useBots();
  const colorMap = useBotColors();
  const router = useRouter();
  const [attachOpen, setAttachOpen] = useState(false);
  // The Unlink question shows outside this section: withdraw it when the card is deleted or closed.
  const asking = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => asking.current?.abort(), [editable, taskRef]);
  const primarySettingSessionId = promoteMutation.isPending
    ? (promoteMutation.variables ?? null)
    : null;
  const unlinkingSessionId = unlinkMutation.isPending
    ? (unlinkMutation.variables?.sessionId ?? null)
    : null;
  return (
    <>
      <TaskConversationView
        key={`${taskRef}:${closedTask}`}
        closedTask={closedTask}
        context={query.data}
        isLoading={query.isPending && Boolean(taskRef)}
        error={query.error ? (query.error as Error) : null}
        actionError={
          promoteMutation.error
            ? `Couldn't make that conversation primary: ${(promoteMutation.error as Error).message}`
            : unlinkMutation.error
              ? `Couldn't unlink that conversation: ${(unlinkMutation.error as Error).message}`
              : null
        }
        bots={bots}
        paletteFor={(botId) => {
          const record = bots.find((b) => b.slug === botId) ?? null;
          return record ? getPalette(colorMap, record.color) : null;
        }}
        onOpen={(session, meta) => {
          if (!meta.slug) return;
          // Browsing durable membership is navigation, not future send intent.
          router.push(`/chat/${encodeURIComponent(meta.slug)}/${encodeURIComponent(session.sessionId)}`);
        }}
        onPromote={(sessionId) => {
          // Only the latest action's failure is shown.
          unlinkMutation.reset();
          promoteMutation.mutate(sessionId);
        }}
        onUnlink={!editable ? undefined : async (session) => {
          const { signal } = asking.current = new AbortController();
          if (!(await confirmAction({
            title: `Unlink ${session.isPrimary ? "the primary" : "this"} conversation from ${taskRef}?`,
            description: session.isPrimary ? "The most recently used remaining conversation becomes primary." : undefined,
            confirmLabel: "Unlink",
            tone: "warn",
          }, signal))) {
            if (signal.aborted) onInterrupted?.();
            return;
          }
          promoteMutation.reset();
          unlinkMutation.mutate({ sessionId: session.sessionId });
        }}
        onAttach={editable ? () => setAttachOpen(true) : undefined}
        primarySettingSessionId={primarySettingSessionId}
        unlinkingSessionId={unlinkingSessionId}
        canPromote={editable}
        onRetry={() => void query.refetch()}
        retrying={query.isRefetching}
        onOpenAssignedChat={assignedBotId ? onOpenAssignedChat : undefined}
        assignedBotName={bots.find((b) => b.slug === assignedBotId)?.name ?? assignedBotId ?? undefined}
      />
      {editable && attachOpen && (
        <LinkToTaskModal
          mode="attach-session"
          taskRef={taskRef}
          onClose={() => setAttachOpen(false)}
        />
      )}
    </>
  );
}
