import { botFileOwnership } from "../workspace/botOwnership";
import type { WorkspaceFile, WorkspaceFileAttribution, WorkspaceGroup } from "@/lib/repoWorkspace";

export type DecisionAction = "commit-bot" | "commit-turn" | "commit-task" | "commit-safe" | "review" | "find-owner" | "commit-aggregate";
export type DecisionPromptInput = {
  action: DecisionAction;
  group: WorkspaceGroup;
  fingerprint: string;
  files: WorkspaceFile[];
  attributionByKey: Record<string, WorkspaceFileAttribution>;
};
export type AggregatePromptInput = Omit<DecisionPromptInput, "action" | "group"> & { groups: WorkspaceGroup[] };

/** Only request data lives in code. Workflow instructions live in the registry. */
export type DecisionRequest = {
  templateKey: string;
  variables: { heading: string; fingerprint: string; bot_id: string; scope: string };
  evidence: string;
};

function buildFileScope(files: WorkspaceFile[], attributionByKey: Record<string, WorkspaceFileAttribution>, botId: string | null) {
  return files.map((file) => {
    const key = `${file.repoId}\u0000${file.staged ? "1" : "0"}\u0000${file.path}`;
    const evidence = attributionByKey[key];
    return {
      repository: file.repoName, repository_id: file.repoId, path: file.path,
      // A bot's own copy: the request is about this exact checkout, not the main folder.
      ...(file.copyBranch != null ? { checkout: file.repoPath, branch: file.copyBranch } : {}),
      staged: file.staged, status: file.status,
      ownership: evidence?.ownership ?? "unattributed",
      ...(botId ? { bot_ownership: botFileOwnership(evidence, botId) } : {}),
      unmatched_changes: evidence?.unmatchedChanges ?? null,
      candidates: evidence?.candidates.map((candidate) => ({
        turn_id: candidate.turnId, bot_id: candidate.botId,
        task_ids: candidate.taskAssociation.status === "unique" ? [candidate.taskAssociation.task.shortId]
          : candidate.taskAssociation.status === "ambiguous" ? candidate.taskAssociation.tasks.map((task) => task.shortId) : [],
        confidence: candidate.confidence, matched_changes: candidate.matchedChanges,
        dirty_changes: candidate.dirtyChanges, dirty_hunks: candidate.dirtyHunks, dirty_coverage: candidate.dirtyCoverage,
      })) ?? [],
    };
  });
}

function requestParts(action: DecisionAction, heading: string, input: Pick<DecisionPromptInput, "files" | "attributionByKey" | "fingerprint">, botId: string | null): DecisionRequest {
  const scope = buildFileScope(input.files, input.attributionByKey, botId);
  const repos = new Map<string, typeof scope>();
  for (const file of scope) {
    const files = repos.get(file.repository_id) ?? [];
    files.push(file);
    repos.set(file.repository_id, files);
  }
  return {
    templateKey: `repos.workspace.${action.replaceAll("-", "_")}`,
    variables: {
      heading, fingerprint: input.fingerprint, bot_id: botId ?? "none",
      scope: [...repos.values()].flatMap((files) => [
        `Repository: ${files[0].repository}${files[0].checkout ? ` (checkout ${files[0].checkout}, branch ${files[0].branch || "detached"})` : ""}`,
        ...files.map((file) => `- ${file.path} (${file.staged ? "staged" : "unstaged"})`), "",
      ]).join("\n").trimEnd(),
    },
    evidence: `Structured scope:\n${JSON.stringify(scope, null, 2)}`,
  };
}

export function buildDecisionRequest(input: DecisionPromptInput): DecisionRequest {
  const botId = input.group.kind === "bot" ? input.group.botIds?.[0] ?? null : null;
  return requestParts(input.action, `Repository workspace decision request: ${input.group.title}`, input, botId);
}

export function buildAggregateDecisionRequest(input: AggregatePromptInput): DecisionRequest {
  const groups = input.groups.map((group) => `- ${group.title}${group.subtitle ? ` (${group.subtitle})` : ""}`).join("\n");
  return requestParts("commit-aggregate", `Aggregate commit request — user-selected files from ${input.groups.length} group${input.groups.length === 1 ? "" : "s"}\n\nSelected groups:\n${groups}`, input, null);
}

/** Fail closed: no code-default instructions and no raw-data-only delivery. */
export async function renderDecisionRequest(input: DecisionRequest, request: typeof fetch = fetch): Promise<string> {
  const response = await request(`/api/chat/proxy/v1/prompts/${encodeURIComponent(input.templateKey)}/preview?scope_type=global`, {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ required_vars: Object.keys(input.variables), variables: input.variables }),
  });
  const payload = await response.json().catch(() => null) as { valid?: boolean; rendered_preview?: unknown; errors?: unknown } | null;
  if (!response.ok || payload?.valid !== true || typeof payload.rendered_preview !== "string" || !payload.rendered_preview.trim()) {
    const detail = Array.isArray(payload?.errors) ? payload.errors.join("; ") : "template unavailable";
    throw new Error(`Could not load ${input.templateKey}: ${detail}`);
  }
  return payload.rendered_preview;
}

export async function buildDecisionPrompt(input: DecisionPromptInput, request: typeof fetch = fetch): Promise<string> {
  const data = buildDecisionRequest(input);
  return `${await renderDecisionRequest(data, request)}\n\n${data.evidence}`;
}
