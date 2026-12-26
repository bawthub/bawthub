"use client";

import { useCallback } from "react";
import { useChatStream } from "@/app/chat/stream/ChatStreamContext";
import { makeMessageId } from "@/app/chat/makeMessageId";
import { resolvedAuthorOr } from "@/app/chat/messageAuthor";
import { useViewerAuthor } from "@/app/chat/useViewerAuthor";
import { admitChatCommand } from "@/app/tasks/admitChatCommand";
import type { AgentProject } from "@/app/tasks/api";
import { dispatchTaskMessage } from "@/app/tasks/dispatchTaskMessage";
import { buildProjectPlanPrompt, fetchProjectContext, type PlannedProject } from "@/app/tasks/projectPlanPrompt";
import { useAppStore } from "@/lib/useAppStore";
import { getClientOrigin } from "@/lib/agentOrigin";
import { useBots } from "@/lib/useBots";
import PlanDispatchButton, { type PlanDispatch } from "./PlanDispatchButton";

/** Ask a bot to plan a whole project, in its chat: there is no task to dispatch. */
export default function ProjectPlanButton({ project }: { project: PlannedProject & Pick<AgentProject, "agentBotId"> }) {
  const chatStream = useChatStream();
  const { bots } = useBots();
  const viewerAuthor = useViewerAuthor(useAppStore((s) => s.selectedUser));

  const dispatch = useCallback<PlanDispatch>(async ({ botId, userId, note, clearContext }) => {
    // Wait only for the reset's admission: it is queued ahead of the plan, and
    // a busy bot can take minutes to finish it. Never plan in the old context.
    if (clearContext && !(await admitChatCommand({ botId, userId, content: "/new" }))) {
      throw new Error("Couldn't clear the bot's context; the plan was not sent.");
    }
    const prompt = await buildProjectPlanPrompt(project, getClientOrigin(), await fetchProjectContext(project.id), note);
    await dispatchTaskMessage(chatStream, bots, {
      botId,
      userId,
      isAgentBot: true,
      userMessage: {
        id: makeMessageId(),
        role: "user",
        content: `Please review and plan project: ${project.name}`,
        author: resolvedAuthorOr("user", userId, viewerAuthor),
        timestamp: new Date().toISOString(),
      },
      requestMessages: [{ role: "user", content: prompt }],
      forwardFullMessageList: true,
      augmentMemory: false,
    });
  }, [project, chatStream, bots, viewerAuthor]);

  return <PlanDispatchButton botId={project.agentBotId} dispatch={dispatch} />;
}
