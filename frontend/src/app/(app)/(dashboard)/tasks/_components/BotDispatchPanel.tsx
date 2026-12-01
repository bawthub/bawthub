"use client";

import { useState, useCallback, useEffect } from "react";
import { Send, Loader2, Zap, CheckCircle2, XCircle } from "lucide-react";
import { useBots } from "@/lib/useBots";
import { useChatStream } from "@/app/chat/stream/ChatStreamContext";
import { dispatchTaskMessage } from "@/app/tasks/dispatchTaskMessage";
import { makeMessageId } from "@/app/chat/makeMessageId";
import { resolvedAuthorOr } from "@/app/chat/messageAuthor";
import { useViewerAuthor } from "@/app/chat/useViewerAuthor";
import { agentsApi, type AgentTask, type TaskStatus } from "@/app/tasks/api";
import {
  buildSpecPrompt,
  buildTaskChatMessage,
  buildTaskExecutionPrompt,
  buildTaskPlanningChatMessage,
  buildDispatchRequestContent,
  fetchProjectContext,
} from "@/app/tasks/taskDispatchPrompt";
import { useAppStore } from "@/app/useAppStore";
import { getClientOrigin } from "@/lib/agentOrigin";
import BotSelector from "./BotSelector";
import PlanDispatchButton from "./PlanDispatchButton";
import { resetContextBeforeDispatch } from "./dispatchContextReset";
import DispatchNoteDialog from "@/app/_components/DispatchNoteDialog";
import { notifyRequestFailure } from "@/app/notifications/notifyRequestFailure";

interface BotDispatchPanelProps {
  task: AgentTask;
  taskId: string;
  taskStatus: TaskStatus;
  currentBotId: string | null;
  onBotSelected: (botId: string | null) => void;
  onDispatched: () => void;
}

export default function BotDispatchPanel({
  task,
  taskId,
  taskStatus,
  currentBotId,
  onBotSelected,
  onDispatched,
}: BotDispatchPanelProps) {
  const { bots } = useBots();
  const chatStream = useChatStream();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(selectedUser);
  const [selectedSlug, setSelectedSlug] = useState(currentBotId ?? "");
  const [executeDispatching, setExecuteDispatching] = useState(false);
  const [planDispatching, setPlanDispatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projectManagerSlug, setProjectManagerSlug] = useState<string | null>(null);
  const [noteDialog, setNoteDialog] = useState<"plan" | "execute" | null>(null);

  const anyDispatching = executeDispatching || planDispatching;

  // Update the shared task snapshot immediately, then persist the selection.
  // ReviewPanel reads that same snapshot, so a REVIEW task cannot keep routing
  // feedback to the bot that was assigned when the popup first opened.
  const handleBotSelect = useCallback(
    (slug: string) => {
      const botId = slug || null;
      setSelectedSlug(slug);
      onBotSelected(botId);
      void agentsApi.updateTask(taskId, { agentBotId: botId })
        .then(() => onDispatched())
        .catch((err) => {
          console.error("Failed to assign bot:", err);
          notifyRequestFailure(err, "Couldn't assign the bot", { source: "Tasks" });
          setSelectedSlug(currentBotId ?? "");
          onBotSelected(currentBotId);
          onDispatched();
        });
    },
    [taskId, currentBotId, onBotSelected, onDispatched],
  );

  const isWorking = taskStatus === "IN_PROGRESS" || taskStatus === "PLANNING";
  const isDone = taskStatus === "COMPLETED";
  const isFailed = taskStatus === "FAILED";
  const assignedBot = currentBotId
    ? bots.find((b) => b.slug === currentBotId) ?? null
    : null;

  useEffect(() => {
    let active = true;

    async function loadProjectManager() {
      if (!task.project?.id) {
        if (active) setProjectManagerSlug(null);
        return;
      }

      try {
        const project = await agentsApi.getProject(task.project.id);
        if (active) setProjectManagerSlug(project.agentBotId ?? null);
      } catch {
        if (active) setProjectManagerSlug(null);
      }
    }

    void loadProjectManager();

    return () => {
      active = false;
    };
  }, [task.project?.id]);

  const planningSlug = projectManagerSlug || selectedSlug;
  const executeSlug = selectedSlug;

  const planningBot = bots.find((b) => b.slug === planningSlug) ?? null;
  const executeBot = bots.find((b) => b.slug === executeSlug) ?? null;

  const buildPlanMessages = useCallback(async (origin: string, note?: string, botOverride?: string) => {
    const projectContext = await fetchProjectContext(task.project?.id);
    const effectiveSlug = botOverride || planningSlug;

    // Build first: a prompt that cannot load must not move the task to PLANNING.
    const systemPrompt = await buildSpecPrompt(task, origin, projectContext);

    await agentsApi.updateTask(taskId, {
      status: "PLANNING" as const,
      agentBotId: effectiveSlug,
      response: null,
    });
    onDispatched();

    return {
      systemPrompt,
      visibleMessage: buildTaskPlanningChatMessage(task, note),
    };
  }, [task, taskId, planningSlug, onDispatched]);

  const handlePlanError = useCallback(async (message: string) => {
    setError(message);
    try {
      await agentsApi.updateTask(taskId, {
        status: "FAILED" as const,
        response: `Dispatch error: ${message}`,
      });
      onDispatched();
    } catch {
      // Ignore follow-up task update failures.
    }
  }, [taskId, onDispatched]);

  const handleExecute = useCallback(async (note?: string, clearContext?: boolean) => {
    if (!executeSlug || anyDispatching) {
      if (!executeSlug) setError("Pick a bot to execute this task.");
      return;
    }
    const dispatchUser = selectedUser?.trim();
    if (!dispatchUser) {
      setError("Select a user first so task runs show up in chat history.");
      return;
    }

    setExecuteDispatching(true);
    setError(null);

    // Reset the dispatching user's context first if requested. A failed reset
    // stops here (task untouched) instead of running in the old context.
    if (clearContext) {
      try {
        await resetContextBeforeDispatch({ botId: executeSlug, userId: dispatchUser });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Couldn't clear the bot's context.");
        setExecuteDispatching(false);
        return;
      }
    }

    try {
      const origin = getClientOrigin();
      const projectContext = await fetchProjectContext(task.project?.id);
      const visibleMessage = buildTaskChatMessage(task, note);
      const systemPrompt = await buildTaskExecutionPrompt(task, origin, projectContext);

      const localUserMessageId = makeMessageId();
      const localTimestamp = new Date().toISOString();
      const userAuthor = resolvedAuthorOr("user", dispatchUser, viewerAuthor);

      await agentsApi.updateTask(taskId, {
        status: "IN_PROGRESS",
        agentBotId: executeSlug,
        response: null,
      });

      onDispatched();

      console.info("[agents.dispatch] execute", { dispatchSource: "agents.execute", userId: dispatchUser, botId: executeSlug, taskId });

      await dispatchTaskMessage(chatStream, bots, {
        botId: executeSlug,
        userId: dispatchUser,
        taskId,
        isAgentBot: true,
        userMessage: {
          id: localUserMessageId,
          role: "user",
          content: visibleMessage,
          author: userAuthor,
          timestamp: localTimestamp,
        },
        requestMessages: [
          { role: "user", content: buildDispatchRequestContent(systemPrompt, note) },
        ],
        forwardFullMessageList: true,
        augmentMemory: false,
        extractMemory: false,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Dispatch failed";
      setError(message);
      try {
        await agentsApi.updateTask(taskId, {
          status: "FAILED",
          response: `Dispatch error: ${message}`,
        });
        onDispatched();
      } catch {
        // Ignore follow-up task update failures.
      }
    } finally {
      setExecuteDispatching(false);
    }
  }, [task, taskId, executeSlug, anyDispatching, onDispatched, selectedUser, viewerAuthor, chatStream, bots]);

  if (bots.length === 0) return null;

  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.02] overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-white/6">
        <Zap className="h-3 w-3 text-violet-400" />
        <span className="text-caption font-semibold text-white/50 uppercase tracking-wider">
          Assign Bot
        </span>

        <span className="inline-flex items-center rounded-full border border-violet-400/25 bg-violet-500/15 px-2 py-0.5 text-caption font-semibold uppercase tracking-wider text-violet-200">
          planning
        </span>
        <span className="inline-flex items-center rounded-full border border-emerald-400/25 bg-emerald-500/15 px-2 py-0.5 text-caption font-semibold uppercase tracking-wider text-emerald-200">
          execute
        </span>

        {assignedBot && isWorking && (
          <span className="ml-auto inline-flex items-center gap-1.5 text-caption text-blue-300">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-400" />
            </span>
            {assignedBot.name} is working...
          </span>
        )}
        {assignedBot && isDone && (
          <span className="ml-auto inline-flex items-center gap-1 text-caption text-emerald-400">
            <CheckCircle2 className="h-3 w-3" />
            {assignedBot.name} finished
          </span>
        )}
        {assignedBot && isFailed && (
          <span className="ml-auto inline-flex items-center gap-1 text-caption text-red-400">
            <XCircle className="h-3 w-3" />
            {assignedBot.name} failed
          </span>
        )}
      </div>

      <div className="px-3 py-3 space-y-2">
        {projectManagerSlug && (
          <div className="rounded-lg border border-violet-400/20 bg-violet-500/10 px-2.5 py-2 text-caption text-violet-200">
            Planning routes to the project manager bot: <span className="font-semibold">{planningBot?.name ?? projectManagerSlug}</span>
          </div>
        )}

        <BotSelector
          selectedSlug={selectedSlug}
          onSelect={handleBotSelect}
          disabled={anyDispatching}
        />
      </div>

      <div className="flex items-center gap-2 px-3 py-2.5 border-t border-white/6">
        {error && (
          <span className="text-caption text-red-400 truncate flex-1">{error}</span>
        )}
        {!error && executeBot && (
          <span className="text-caption text-white/50 flex-1 truncate">
            {selectedUser
              ? `Execute bot: ${executeBot.name}${planningBot ? ` · Planner: ${planningBot.name}` : ""} · chat user ${selectedUser}`
              : "Select a user first so this task can appear in chat history"}
          </span>
        )}
        {!error && !executeBot && (
          <span className="text-caption text-white/50 flex-1 italic">
            Select a bot above
          </span>
        )}

        <PlanDispatchButton
          botId={planningSlug || null}
          buildMessages={buildPlanMessages}
          onDispatched={onDispatched}
          onError={(msg) => void handlePlanError(msg)}
          onDispatchingChange={setPlanDispatching}
          taskShortId={task.shortId}
          label={task.planned ? "Resend plan" : "Plan"}
          disabled={executeDispatching}
        />

        <button
          type="button"
          onClick={(e) => {
            if (e.shiftKey) {
              void handleExecute("");
            } else {
              setNoteDialog("execute");
            }
          }}
          disabled={!executeSlug || !selectedUser || anyDispatching}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-3 text-caption font-semibold text-emerald-200 transition-all hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/60 disabled:opacity-30 disabled:cursor-not-allowed"
          title="Shift+click to dispatch without note"
        >
          {executeDispatching ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Dispatching...
            </>
          ) : (
            <>
              <Send className="h-3.5 w-3.5" />
              Execute
            </>
          )}
        </button>
      </div>

      {noteDialog === "execute" && (
        <DispatchNoteDialog
          mode="execute"
          taskShortId={task.shortId}
          dispatching={executeDispatching}
          onConfirm={(note, _botOverride, clearContext) => {
            setNoteDialog(null);
            void handleExecute(note, clearContext);
          }}
          onCancel={() => setNoteDialog(null)}
        />
      )}
    </div>
  );
}
