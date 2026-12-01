import { isCommittableFile } from "./committable";
import { buildChangedFileGroups } from "./fileTree";
import type { ChangedFilesSummary } from "./types";

const SCOPED_COMMIT_PROMPT_KEY = "chat.scoped_commit";

type PromptPreviewResponse = {
  valid?: boolean;
  rendered_preview?: unknown;
  errors?: unknown;
};

/** Build only the turn-specific data inserted into the registry-owned prompt.
 *  Scratch files (`in_repo === false`) are excluded — they can't be committed. */
export function buildScopedCommitScope(summary: ChangedFilesSummary): string {
  const groups = buildChangedFileGroups(summary.files.filter((file) => isCommittableFile(file) && !file.ignored));
  return groups.flatMap((group) => {
    const unique = (files: { path: string }[]) => Array.from(new Set(files.map((file) => file.path)));
    // TASK-1218: paths stay verbatim; command-observed ones get their own note line.
    type ScopeFile = { path: string; entry: { provenance?: string | null } };
    const viaCommand = (files: ScopeFile[]) => {
      const paths = unique(files.filter((file) => file.entry.provenance === "command_observation"));
      return paths.length ? [`Observed via shell command, not an Edit/Write tool: ${paths.join(", ")}`] : [];
    };
    // TASK-1275: resolved rows are partitioned per workspace so a commit never
    // silently mixes the canonical checkout with an isolated workspace.
    const resolved = new Set(group.workspaces.flatMap((ws) => ws.files.map((file) => file.entry)));
    const legacy = group.files.filter((file) => !resolved.has(file.entry));
    return [
      ...group.workspaces.flatMap((ws) => [
        `Repository: ${group.label}`,
        ws.kind === "canonical"
          ? "Workspace: canonical checkout"
          : `Workspace: isolated ${ws.workspaceId}${ws.branch ? ` (branch ${ws.branch})` : ""}`,
        ...unique(ws.files).map((path) => `- ${path}`),
        ...viaCommand(ws.files),
      ]),
      ...(legacy.length
        ? [`Repository: ${group.label}`, ...unique(legacy).map((path) => `- ${path}`), ...viaCommand(legacy)]
        : []),
    ];
  }).join("\n");
}

/** Ask llm-bawt to validate and render the live prompt-catalog template. */
export async function renderScopedCommitPrompt(
  summary: ChangedFilesSummary,
  request: typeof fetch = fetch,
): Promise<string> {
  const response = await request(
    `/api/chat/proxy/v1/prompts/${encodeURIComponent(SCOPED_COMMIT_PROMPT_KEY)}/preview?scope_type=global`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        required_vars: ["scope"],
        variables: { scope: buildScopedCommitScope(summary) },
      }),
    },
  );
  const payload = await response.json().catch(() => null) as PromptPreviewResponse | null;
  const rendered = payload?.rendered_preview;
  if (!response.ok || payload?.valid === false || typeof rendered !== "string" || !rendered.trim()) {
    const detail = Array.isArray(payload?.errors) ? payload.errors.join("; ") : "prompt unavailable";
    throw new Error(`Could not render scoped commit prompt: ${detail}`);
  }
  return rendered;
}
