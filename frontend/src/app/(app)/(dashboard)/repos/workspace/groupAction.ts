import type { DecisionAction } from "../actions/buildDecisionPrompt";
import { botGroupAction, provenBotIds } from "./botOwnership";
import type { WorkspaceFile, WorkspaceFileAttribution, WorkspaceGroup } from "@/lib/repoWorkspace";
import { writableGroup } from "./writableGroup";

export type GroupAction = {
  action: DecisionAction;
  group: WorkspaceGroup;
  files: WorkspaceFile[];
  /** Suggested recipient; null means the user picks one. */
  targetBotId: string | null;
};

/**
 * More than one bot's files, at least one of them in a bot's own copy: no
 * single bot can commit that, so it is reviewed, never requested (TASK-3722).
 */
export function spansBotCopies(files: readonly WorkspaceFile[], keys: readonly string[], attributionByKey: Record<string, WorkspaceFileAttribution>): boolean {
  if (!files.some((file) => file.copyBranch != null)) return false;
  return new Set(keys.flatMap((key) => provenBotIds(attributionByKey[key]))).size > 1;
}

/** The only bot with proven edits in these files; null when there is none or more than one. */
export function commonOwner(keys: readonly string[], attributionByKey: Record<string, WorkspaceFileAttribution>): string | null {
  const owners = new Set(keys.flatMap((key) => provenBotIds(attributionByKey[key])));
  return owners.size === 1 ? [...owners][0] : null;
}

/**
 * The one action a group offers. A commit request covers only files that can
 * be requested; a group with none of those can still be reviewed, or have its
 * owner looked for. A commit always goes to the files' proven owner: a group's
 * bots also include authors of earlier commits, who may not own any of them.
 */
export function groupAction(
  group: WorkspaceGroup,
  filesByKey: Record<string, WorkspaceFile>,
  attributionByKey: Record<string, WorkspaceFileAttribution>,
): GroupAction | null {
  if (group.kind === "repository" || group.kind === "status" || group.kind === "unchecked") return null;
  const everything = { group, files: group.fileKeys.map((key) => filesByKey[key]).filter(Boolean) };
  if (!everything.files.length) return null;
  const target = (keys: readonly string[]) => group.botIds?.[0]
    ?? keys.flatMap((key) => attributionByKey[key]?.candidates.flatMap((candidate) => candidate.botId ?? []) ?? [])[0]
    ?? null;
  const review = (scope: typeof everything): GroupAction => ({
    ...scope, action: group.kind === "unattributed" ? "find-owner" : "review", targetBotId: target(group.fileKeys),
  });
  if (group.kind === "shared" || group.kind === "unattributed") return review(everything);

  const writable = writableGroup(group, filesByKey);
  if (!writable) return review(everything);
  const keys = writable.group.fileKeys;
  if (spansBotCopies(writable.files, keys, attributionByKey)) return review(everything);
  const botId = group.kind === "bot" ? group.botIds?.[0] ?? null : null;
  if (botId) return { ...writable, action: botGroupAction(keys, attributionByKey, botId), targetBotId: botId };
  const safe = keys.filter((key) => attributionByKey[key]?.ownership === "owned").length;
  const owner = commonOwner(keys, attributionByKey);
  if (!owner || safe === 0) return review(everything);
  const action: DecisionAction = safe < keys.length || group.kind === "no-task" ? "commit-safe"
    : group.kind === "turn" ? "commit-turn" : "commit-task";
  return { ...writable, action, targetBotId: owner };
}
