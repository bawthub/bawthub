"use client";

/**
 * useTaskCopyActions — shared copy actions for a task.
 *
 * Extracted from TaskRow so the same two actions (copy quicklink, copy agent
 * prompt) and their transient "copied" feedback are reused by
 * both the task row header and the shared TaskDetailView modal header — one
 * implementation, no drift.
 */

import { useCallback, useState, type MouseEvent } from "react";
import { agentsApi, type AgentTask } from "@/app/tasks/api";
import { getClientOrigin } from "@/lib/agentOrigin";
import { copyToClipboard, copyToClipboardDeferred } from "@/lib/clipboard";
import { buildAgentPrompt, renderTaskCopyPolicy } from "./taskAgentPrompt";

/**
 * Snapshot the task at copy time (the row/modal copy may be stale) plus its
 * project briefing, then render the MCP-first agent prompt. Each fetch falls
 * back independently so a copy never fails outright.
 */
async function buildAgentPromptForCopy(task: AgentTask): Promise<string> {
  const fresh = await agentsApi.getTask(task.id).catch(() => task);
  const projectContext = fresh.project
    ? await agentsApi.getProjectContext(fresh.project.id).catch(() => null)
    : null;
  const policy = await renderTaskCopyPolicy(fresh.shortId).catch(() => null);
  return buildAgentPrompt(fresh, { projectContext, policy, copiedAt: new Date() });
}

export function useTaskCopyActions(task: AgentTask) {
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  const handleCopyLink = useCallback(async (e?: MouseEvent) => {
    e?.stopPropagation();
    const origin = getClientOrigin();
    const url = `${origin}/tasks/tasks/${encodeURIComponent(task.shortId)}`;
    if (await copyToClipboard(url)) {
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    }
  }, [task.shortId]);

  const handleCopy = useCallback(async (e?: MouseEvent) => {
    e?.stopPropagation();
    // Start the write inside the click gesture; the prompt resolves after the
    // fresh-task fetch. Only flash "copied" when the write actually succeeded.
    if (await copyToClipboardDeferred(buildAgentPromptForCopy(task))) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }, [task]);

  return { copied, linkCopied, handleCopy, handleCopyLink };
}
