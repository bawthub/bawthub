import type { AgentProject } from "./api";

type ProjectChatPromptTask = Pick<
  NonNullable<AgentProject["tasks"]>[number],
  "shortId" | "title" | "status" | "agentBotId"
>;

export type ProjectChatPromptProject = Pick<
  AgentProject,
  "name" | "description" | "contextPrompt"
> & {
  tasks?: ProjectChatPromptTask[];
};

export function buildProjectChatSystemMessage(project: ProjectChatPromptProject): string {
  const lines: string[] = [];

  lines.push(`You are the project manager for "${project.name}".`);
  lines.push("");

  if (project.description) {
    lines.push("## Project Description");
    lines.push(project.description);
    lines.push("");
  }

  if (project.contextPrompt.trim()) {
    lines.push("## Context");
    lines.push(project.contextPrompt.trim());
    lines.push("");
  }

  if ((project.tasks?.length ?? 0) > 0) {
    lines.push("## Tasks");
    for (const task of project.tasks ?? []) {
      const assignedBot = task.agentBotId ? ` (assigned: ${task.agentBotId})` : "";
      lines.push(`- [${task.status}] ${task.shortId}: ${task.title}${assignedBot}`);
    }
    lines.push("");
  }

  lines.push(
    "The user is discussing project direction and next steps with you inside the shared bot chat. Be concise, actionable, and grounded in the current project context above.",
  );

  return lines.join("\n");
}
