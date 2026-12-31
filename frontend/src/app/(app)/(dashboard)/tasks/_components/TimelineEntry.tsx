"use client";

import { useState, useCallback } from "react";
import Link from "@/lib/AppLink";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Loader2,
  Send,
  AlertCircle,
  Eye,
  Wrench,
  Clock,
  Zap,
  Gauge,
  OctagonAlert,
} from "lucide-react";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { useTurnProvider } from "@/app/chat/usage/turnProvider";
import { recordedTurnCost, withEarlierCost } from "@/app/chat/usage/turnCostSemantics";
import {
  getPalette,
  bubbleStyle,
  getBubbleShapeClass,
  type BotColorMap,
} from "@/lib/botColorUtils";
import { QuestionAnswers } from "@/app/chat/InlineQuestion";
import { QuestionForm } from "@/app/chat/QuestionPicker";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { agentsApi, type AgentTask } from "@/app/tasks/api";
import { useBots } from "@/lib/useBots";
import { asBotSlug } from "@/lib/botSlug";
import { useAppStore } from "@/lib/useAppStore";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import PromptHoverPreview from "./PromptHoverPreview";
import { promptBot, promptLabel } from "./promptAuthor";
import { runRelayDispatch, sendRelayDirective } from "./relayActions";
import ReviewPanel from "./ReviewPanel";
import { BlockedReason } from "./BlockedReasonDialog";
import {
  DEFAULT_RING,
  TaskCardDetail,
  TaskCardFrame,
  TaskCardHeader,
  TaskCardMeta,
  TaskCardRgbBadge,
  TaskStepProgress,
  hasTaskCardMeta,
  WAITING_RING,
  WAITING_SHADOW,
} from "./TaskCard";
import TurnResponseViewport from "./TurnResponseViewport";
import type { RelayTimeGroup } from "./relayTimeGroups";
import { ageLabel, contextPct, contextTotal, fullTimestamp, latencyLabel, shortModel, timeLabel, tokenLabel, useLatestBotResponse, useLatestUserPrompt, type TimelineEntry as TEntry, type TimelineKind, type TokenUsage } from "./useTimelineData";

// ── Accent tokens per kind ──

const KIND_CONFIG: Record<
  TimelineKind,
  {
    rgb: string;
    label: string;
    icon: typeof AlertCircle;
  }
> = {
  turn: {
    rgb: "148 163 184",
    label: "Prompt",
    icon: Clock, // unused for turns
  },
  question: {
    rgb: "245 158 11",
    label: "Awaiting answer",
    icon: Zap,
  },
  "needs-you": {
    rgb: "250 204 21",
    label: "Needs you",
    icon: Eye,
  },
  blocked: {
    rgb: "251 146 60",
    label: "Blocked",
    icon: OctagonAlert,
  },
  failed: {
    rgb: "244 63 94",
    label: "Failed",
    icon: AlertCircle,
  },
  queued: {
    rgb: "56 189 248",
    label: "Queued",
    icon: Clock,
  },
  idle: {
    rgb: "100 116 139",
    label: "Idle",
    icon: Send,
  },
  unassigned: {
    rgb: "148 163 184",
    label: "Unassigned",
    icon: Wrench,
  },
};

// ── In-progress task list — shown inside a bot card ("Working on") and as the
// body of the standalone Unassigned card. Compact rows; click opens the task. ──
function AssignedTasks({
  tasks,
  openTask,
}: {
  tasks: AgentTask[];
  openTask: (shortId: string) => void;
}) {
  if (!tasks || tasks.length === 0) return null;
  return (
    <div className="space-y-0.5 border-t border-white/[0.06] px-3 py-2">
      <div className="flex items-center gap-1.5 px-1 pb-0.5">
        <Wrench className="h-2.5 w-2.5 text-sky-300/60" />
        <span className="text-caption font-medium uppercase tracking-wider text-white/35">
          Working on
        </span>
        <span className="text-caption tabular-nums text-white/25">{tasks.length}</span>
      </div>
      {tasks.map((t) => {
        const steps = t.steps ?? [];
        const done = steps.filter((s) => s.status === "COMPLETED").length;
        const total = steps.length;
        return (
          <button
            key={t.id}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openTask(t.shortId);
            }}
            className="flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left transition-colors hover:bg-white/[0.05]"
          >
            <span className="shrink-0 font-mono text-caption text-sky-300/70">{t.shortId}</span>
            <span className="min-w-0 flex-1 truncate text-caption text-white/70">{t.title}</span>
            {total > 0 && (
              <span className="shrink-0 font-mono text-caption tabular-nums text-white/30">
                {done}/{total}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ── Status indicator for turns ──

const STATUS_CHIP =
  "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider";

// Neutral meta pill for header metrics (tools · latency · context · model).
// Dark filled bg + hairline ring so they read as discrete chips against the
// card and keep the text legible.
const META_PILL =
  "inline-flex shrink-0 items-center gap-0.5 rounded-md bg-black/40 px-1.5 py-0.5 text-caption tabular-nums ring-1 ring-inset ring-white/10";

// ── Context/token usage chip ──
// Shows how much of the model's context window this turn consumed, colored by
// pressure (cyan → yellow → red), with output tokens + $cost in the hover.
function ContextChip({ tu, model }: { tu: TokenUsage; model?: string }) {
  const provider = useTurnProvider(model, tu.access_path);
  const cost = withEarlierCost(recordedTurnCost(tu, provider?.billingMode), tu.route_switch, provider?.billingMode === "metered");
  const total = contextTotal(tu);
  if (total <= 0) return null;
  const pct = contextPct(tu);
  const color =
    pct == null
      ? "text-white/40"
      : pct >= 90
        ? "text-red-300/90"
        : pct >= 65
          ? "text-yellow-300/90"
          : "text-cyan-300/80";
  const out = tu.output_tokens ?? 0;
  const title = [
    `Context: ${total.toLocaleString()}${tu.context_window ? ` / ${tu.context_window.toLocaleString()}` : ""} tokens${pct != null ? ` (${pct}%)` : ""}`,
    out > 0 ? `Output: ${out.toLocaleString()} tokens` : "",
    cost.usd != null ? `${cost.estimated ? "Estimated cost" : "Recorded cost"}: $${cost.usd < 1 ? cost.usd.toFixed(4) : cost.usd.toFixed(2)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span className={`${META_PILL} ${color}`} title={title}>
      <Gauge className="h-2.5 w-2.5" />
      {tokenLabel(total)}
      {pct != null && <span className="text-white/35">{pct}%</span>}
    </span>
  );
}

function TurnStatusBadge({ status, isStreaming }: { status?: string; isStreaming: boolean }) {
  if (isStreaming) {
    return (
      <span className={`${STATUS_CHIP} bg-emerald-500/20 text-emerald-300 ring-1 ring-inset ring-emerald-400/30`}>
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        Working
      </span>
    );
  }
  if (status === "ok" || status === "complete") {
    return (
      <span className={`${STATUS_CHIP} bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-400/20`}>
        <Check className="h-2.5 w-2.5" />
        Done
      </span>
    );
  }
  if (status === "timeout") {
    return (
      <span className={`${STATUS_CHIP} bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-400/25`}>
        <Clock className="h-2.5 w-2.5" />
        Timeout
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className={`${STATUS_CHIP} bg-rose-500/15 text-rose-300 ring-1 ring-inset ring-rose-400/25`}>
        <AlertCircle className="h-2.5 w-2.5" />
        Error
      </span>
    );
  }
  return null;
}

// ── Main component ──

function TimelineEntryContent({
  entry,
  colorMap,
  now,
  userId,
  onAdvance,
  isReplying = false,
  onToggleReply,
  fillContainer = false,
  timeGroup,
}: {
  entry: TEntry;
  colorMap: BotColorMap;
  /** Ambient time cohort for grid cards only. Never affects card order. */
  timeGroup?: RelayTimeGroup;
  now: number;
  userId: string;
  onAdvance: () => void;
  /** True when THIS card owns the inline reply composer (only one at a time
   *  across the whole page). Set by the parent from `activeReplyBotSlug`. */
  isReplying?: boolean;
  /** Toggle whether this card's inline composer is open. Passing `null`
   *  closes any open composer without opening a new one. */
  onToggleReply?: (slug: string | null) => void;
  /** When true, the turn card fills its parent's height and the response
   *  viewport grows to consume leftover space. Used by the Relay grid. */
  fillContainer?: boolean;
}) {
  const config = KIND_CONFIG[entry.kind];
  const palette = entry.botId ? getPalette(colorMap, entry.botColor) : null;
  const liveResponse = useLatestBotResponse(entry.botSlug);
  const livePrompt = useLatestUserPrompt(entry.botSlug);
  const { bots } = useBots();
  const botIcon = useBotIcon();
  const viewerId = useAppStore((s) => s.selectedUser);
  const navigateToBot = useNavigateToBot();
  const openTaskModal = useTaskModalStore((s) => s.openTask);
  const openTaskByShortId = useCallback(
    (shortId: string) => openTaskModal(shortId),
    [openTaskModal],
  );

  const [busy, setBusy] = useState(false);
  const [resolved, setResolved] = useState(false);

  // Idle directive state
  const [directive, setDirective] = useState("");
  // Failure from the last card action (dispatch / directive).
  const [actionError, setActionError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  // ── Action handlers ──

  const handleDispatch = async (botId: string) => {
    if (!entry.task) return;
    setActionError(null);
    const taskId = entry.task.id;
    const result = await runRelayDispatch(() => agentsApi.dispatchTask(taskId, { botId, userId }));
    if (!result.ok) {
      setActionError(result.error);
      return;
    }
    setResolved(true);
    onAdvance();
  };

  const handleDirective = async () => {
    const content = directive.trim();
    if (!entry.botId || !content) return;
    setActionError(null);
    const result = await sendRelayDirective({ botId: entry.botId, userId, content });
    // Keep the typed directive on failure so it is not lost.
    if (!result.ok) {
      setActionError(result.error);
      return;
    }
    setDirective("");
    onAdvance();
  };

  // ── Render ──

  if (resolved) return null;

  const IconComponent = config.icon;

  // ══════════════════════════════════════════════
  // TURN: mini chat-bubble card
  // ══════════════════════════════════════════════
  if (entry.kind === "turn") {
    const hasCardResponse = entry.isStreaming || !!(liveResponse || entry.responseTail || entry.responsePreview);
    // During a live stream the turn log hasn't caught the new prompt yet — prefer
    // the store's in-flight prompt so it stays paired with the streaming response.
    const live = entry.isStreaming ? livePrompt : null;
    const cardPrompt = live?.content || entry.userPrompt || "—";
    const cardPromptAuthor = live ? live.author : entry.promptAuthor;
    const cardPromptBot = promptBot(cardPromptAuthor);
    const cardPromptLabel = promptLabel(cardPromptAuthor, viewerId, (slug) => bots.find((bot) => bot.slug === slug)?.name);
    // Waiting on the user (pending question OR tool approval) → yellow outline;
    // done+quiet stays default.
    const waiting = !!entry.hasQuestion || !!entry.hasApproval;
    // Age changes only the painted background, never foreground opacity or
    // bot identity colors. Live / selected / waiting cards retain full color.
    const fade = !entry.isStreaming && !waiting && !isReplying ? timeGroup?.fade ?? 0 : 0;
    const surfacePalette = palette && fade > 0
      ? { ...palette, bubbleBg: `color-mix(in srgb, ${palette.bubbleBg} ${(1 - fade) * 100}%, #172033)` }
      : palette;

    // Card click behavior:
    //   • no handler wired → deep-link to full chat (fallback for split view
    //     entries that don't get a composer)
    //   • handler wired → toggle inline composer for this bot (only one open
    //     at a time). Click same card again to close.
    const activate = () => {
      if (onToggleReply && entry.botSlug) {
        onToggleReply(entry.botSlug);
        return;
      }
      const slug = asBotSlug(entry.botSlug, bots);
      if (slug) navigateToBot(slug, { surface: "chat" });
    };
    return (
      <div
        data-prompt-card=""
        role="button"
        tabIndex={0}
        aria-expanded={isReplying}
        onClick={activate}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activate();
          }
        }}
        className={`group relative isolate cursor-pointer overflow-hidden ring-1 ring-inset transition-[transform,filter,box-shadow] duration-200 ease-out hover:z-20 hover:-translate-y-0.5 hover:brightness-110 focus-visible:z-20 focus-visible:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 active:translate-y-0 motion-reduce:transform-none ${getBubbleShapeClass(false)} ${waiting ? WAITING_RING : DEFAULT_RING} ${isReplying ? "z-30 ring-2 ring-cyan-300/70" : ""} ${fillContainer ? "flex h-full flex-col" : ""}`}
        style={{
          ...bubbleStyle(surfacePalette, false),
          // Selected-card glow — the cyan ring above marks the target for
          // the docked composer; this outer shadow makes it obvious from
          // across the wall which card you tapped, even before the
          // keyboard opens. Overrides waiting glow when both apply
          // (selected wins — user intent beats ambient state).
          ...(isReplying
            ? { boxShadow: "0 0 0 1px rgba(103,232,249,0.5), 0 0 28px 6px rgba(103,232,249,0.35)" }
            : waiting
              ? { boxShadow: WAITING_SHADOW }
              : {}),
        }}
      >
        {/* Compact single-line identity/status rail. The previous 36px chat
            target plus a two-line timestamp made this chrome taller than the
            prompt on mobile. The whole card remains the generous primary tap
            target; this small arrow is only the direct-to-chat shortcut. */}
        <div className="flex min-w-0 items-center gap-1.5 px-3 py-1">
          <BotChip
            name={entry.botName}
            palette={palette}
            avatar={entry.botAvatar}
            size="sm"
            variant="glass"
            className="max-w-[60%] truncate"
          />
          {entry.hasQuestion && (
            <span
              className="flex shrink-0 items-center gap-0.5 rounded-full border border-amber-400/25 bg-amber-500/15 px-1.5 py-0.5 text-caption font-semibold text-amber-300"
              title="This bot has a pending question"
            >
              <Zap className="h-2 w-2" />?
            </span>
          )}
          <div className="flex-1" />
          {entry.timestamp ? (
            <span
              className="shrink-0 whitespace-nowrap font-mono text-caption tabular-nums text-white/45"
              title={`${fullTimestamp(entry.timestamp)}${timeGroup ? ` · ${timeGroup.label}` : ""}`}
              aria-label={`${timeLabel(entry.timestamp)}, ${ageLabel(entry.timestamp, now)} ago${timeGroup ? `; time group ${timeGroup.number}: ${timeGroup.label}` : ""}`}
            >
              <span className="text-white/65">{timeLabel(entry.timestamp)}</span>
              <span aria-hidden="true"> · </span>
              {ageLabel(entry.timestamp, now)}
            </span>
          ) : null}
          <TurnStatusBadge status={entry.turnStatus} isStreaming={entry.isStreaming} />
          {entry.botSlug && (
            <Link
              href={`/chat/${entry.botSlug}`}
              onClick={(e) => e.stopPropagation()}
              className="-mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-white/40 transition-colors hover:bg-white/[0.07] hover:text-white/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
              title={`Open ${entry.botName} in chat`}
              aria-label={`Open ${entry.botName} in chat`}
            >
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={2.25} />
            </Link>
          )}
        </div>

        {/* Response-first chat surface. Prompt stays one compact context line;
            no second title bar or divider before the answer. */}
        {((cardPrompt !== "—" && cardPromptLabel) || hasCardResponse || entry.hasQuestion) && (
          <div className={fillContainer ? "flex min-h-0 flex-1 flex-col" : undefined}>
            {cardPrompt !== "—" && cardPromptLabel && (
              <PromptHoverPreview prompt={cardPrompt} label={cardPromptLabel}
                fullLabel={isReplying && cardPromptBot ? <>{botIcon(cardPromptBot)}<span className="min-w-0 break-words">{cardPromptLabel}</span></> : null}
                onTaskReference={openTaskByShortId} />
            )}
            {(hasCardResponse || entry.hasQuestion) && (
              <TurnResponseViewport
                botId={entry.botId}
                turnId={entry.turnId}
                streaming={entry.isStreaming}
                fillContainer={fillContainer}
              />
            )}
            {((entry.toolCallCount != null && entry.toolCallCount > 0) ||
              (entry.latencyMs != null && entry.latencyMs > 0) ||
              entry.tokenUsage ||
              entry.model) && (
              <div className="flex items-center gap-1.5 overflow-hidden border-t border-white/10 px-3 py-1.5">
                {entry.toolCallCount != null && entry.toolCallCount > 0 && (
                  <span className={`${META_PILL} text-white/50`} title={`${entry.toolCallCount} tool call${entry.toolCallCount === 1 ? "" : "s"}`}>
                    <Wrench className="h-2.5 w-2.5" />
                    {entry.toolCallCount}
                  </span>
                )}
                {entry.latencyMs != null && entry.latencyMs > 0 && (
                  <span className={`${META_PILL} text-white/50`} title={`Response latency ${latencyLabel(entry.latencyMs)}`}>
                    <Clock className="h-2.5 w-2.5" />
                    {latencyLabel(entry.latencyMs)}
                  </span>
                )}
                {entry.tokenUsage && <ContextChip tu={entry.tokenUsage} model={entry.model} />}
                {entry.model && (
                  <span className={`${META_PILL} shrink truncate font-mono text-violet-300/55`} title={`Model: ${entry.model}`}>
                    {shortModel(entry.model)}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Assigned IN_PROGRESS tasks for this bot */}
        {entry.assignedTasks && entry.assignedTasks.length > 0 && (
          <AssignedTasks tasks={entry.assignedTasks} openTask={openTaskByShortId} />
        )}
      </div>
    );
  }

  // ══════════════════════════════════════════════
  // NON-TURN: bordered card (question / review / failed / queued / idle /
  // unassigned per-task). Border color = kind's status color; no dot, no
  // accent bar. Unassigned orphan tasks render one card each here (same as
  // queued/review/failed) so a wall of tiles all read as first-class cards.
  // ══════════════════════════════════════════════

  const taskKind =
    entry.kind === "needs-you" || entry.kind === "blocked" || entry.kind === "failed" || entry.kind === "queued" || entry.kind === "unassigned";
  const steps = entry.task?.steps ?? [];
  const dispatchable = entry.kind === "queued" && !!entry.task?.agentBotId;

  const closedQuestion = entry.question?.closed;

  return (
    <TaskCardFrame waiting={entry.kind === "question" && !closedQuestion}>
      <TaskCardHeader
        shortId={entry.task?.shortId}
        // The question itself leads the card's body, in full.
        title={entry.kind === "question" ? undefined : entry.userPrompt || ""}
        palette={palette}
        badge={closedQuestion
          ? <TaskCardRgbBadge rgb="52 211 153" label={closedQuestion.status} icon={Check} />
          : <TaskCardRgbBadge rgb={config.rgb} label={config.label} icon={IconComponent} />}
        bot={entry.botId ? { name: entry.botName, avatar: entry.botAvatar } : null}
        timestamp={entry.timestamp}
        now={now}
        onOpen={entry.task ? () => openTaskModal(entry.task!.id) : undefined}
        onTaskReference={openTaskByShortId}
      />

      {/* Task detail — description + step progress */}
      {entry.task && taskKind && (
        <TaskCardDetail description={entry.task.description} response={entry.task.response}>
          <BlockedReason status={entry.task.status} reason={entry.task.blockedReason} className="mb-2" />
          <TaskStepProgress
            done={steps.filter((s) => s.status === "COMPLETED").length}
            failed={steps.filter((s) => s.status === "FAILED").length}
            running={steps.filter((s) => s.status === "RUNNING").length}
            total={steps.length}
            steps={steps}
          />
        </TaskCardDetail>
      )}

      {entry.question && (
        <div className="border-t border-white/[0.06] px-4 pb-4 pt-3">
          {closedQuestion
            ? <QuestionAnswers question={{ ...closedQuestion, arguments: entry.question.open.arguments }} />
            : <QuestionForm question={entry.question.open} botId={entry.botId} />}
        </div>
      )}

      {/* Inline content — idle */}
      {entry.kind === "idle" && (
        <div className="border-t border-white/[0.06] px-4 pb-3 pt-3">
          {/* ── IDLE: directive input ── */}
          <div className="flex flex-col gap-1.5">
            <textarea
              value={directive}
              disabled={busy}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setDirective(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  (e.metaKey || e.ctrlKey) &&
                  directive.trim()
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  void run(handleDirective);
                }
              }}
              rows={1}
              placeholder={`Tell ${entry.botName} what to do next… (⌘↵)`}
              className="resize-y rounded-lg border border-white/10 bg-black/20 px-3 py-1.5 text-label text-white/85 outline-none transition-colors placeholder:text-white/30 focus:border-sky-400/35"
            />
          </div>

          {/* ── Action buttons ── */}
          <div className="mt-2 flex items-center gap-2">
            {/* Idle: dispatch directive */}
            <button
              disabled={busy || !directive.trim()}
              onClick={(e) => {
                e.stopPropagation();
                run(handleDirective);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/30 bg-sky-500/20 px-3 py-1.5 text-caption font-semibold text-sky-300 backdrop-blur-sm transition-all hover:bg-sky-500/30 hover:border-sky-400/50 disabled:cursor-not-allowed disabled:opacity-30"
            >
              {busy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Send className="h-3 w-3" />
              )}
              Send
              <kbd className="hidden items-center gap-0.5 rounded bg-black/20 px-1 text-caption sm:inline-flex">
                ⌘↵
              </kbd>
            </button>
          </div>
        </div>
      )}

      {/* Task footer: metadata plus status-specific controls. Needs-you cards reuse
          the full review workflow instead of exposing an approve-only shortcut. */}
      {/* Gated on real content, so an empty footer leaves no bare divider. */}
      {taskKind &&
        entry.task &&
        (hasTaskCardMeta(entry.task.priority, entry.task.project) ||
          dispatchable ||
          entry.kind === "needs-you") && (
          <div className="border-t border-white/[0.06]">
            <TaskCardMeta priority={entry.task.priority} project={entry.task.project}>
              {dispatchable && (
                <button
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    run(() => handleDispatch(entry.task!.agentBotId!));
                  }}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-sky-400/30 bg-sky-500/20 px-3 py-2 text-caption font-semibold text-sky-300 backdrop-blur-sm transition-all hover:border-sky-400/50 hover:bg-sky-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/60 disabled:opacity-30 sm:min-h-0 sm:py-1.5"
                >
                  {busy ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <ArrowRight className="h-3 w-3" />
                  )}
                  Dispatch
                </button>
              )}
            </TaskCardMeta>
            {entry.kind === "needs-you" && (
              <div className="px-4 pb-4 pt-3">
                <ReviewPanel
                  task={entry.task}
                  variant="inline"
                  onDone={() => {
                    setResolved(true);
                    onAdvance();
                  }}
                />
              </div>
            )}
          </div>
        )}
      {actionError && (
        <p role="alert" className="flex items-start gap-1.5 border-t border-white/[0.06] px-4 py-2 text-caption text-rose-300">
          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
          {actionError}
        </p>
      )}
    </TaskCardFrame>
  );
}

// Remount local answer/directive state when the card represents a new action.
export default function TimelineEntry(props: React.ComponentProps<typeof TimelineEntryContent>) {
  const { entry } = props;
  return <TimelineEntryContent key={`${entry.id}:${entry.needsAction}:${entry.kind}`} {...props} />;
}
