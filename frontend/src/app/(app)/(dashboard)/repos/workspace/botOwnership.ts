import type { DecisionAction } from "../actions/buildDecisionPrompt";
import type { WorkspaceCandidate, WorkspaceFileAttribution } from "@/lib/repoWorkspace";

export type BotOwnership = "owned" | "shared" | "unattributed";

/** Candidates backed by matching current bytes. `probable` is a path/tool
 *  record only — useful provenance, never enough for a safe action. This is
 *  the same split llm-bawt's `attribute_workspace` uses for file ownership. */
function provenCandidates(evidence: WorkspaceFileAttribution | undefined): WorkspaceCandidate[] {
  return evidence?.candidates.filter((candidate) => candidate.confidence !== "probable") ?? [];
}

/** Distinct bots with proven (byte-matched) changes in the file. */
export function provenBotIds(evidence: WorkspaceFileAttribution | undefined): string[] {
  return [...new Set(provenCandidates(evidence).flatMap((candidate) => candidate.botId ? [candidate.botId] : []))];
}

/**
 * File ownership from one bot's point of view.
 *
 * Global `owned` needs exactly one exact/strong turn. A file that two turns of
 * the *same* bot changed comes back `shared` even though every line is that
 * bot's. Here, `owned` = every current change was matched to this bot's turns
 * (proven candidates exist, all belong to it, nothing unmatched). Globally
 * owned files owned by this bot stay owned; nothing is loosened beyond "all
 * the matched evidence points at one bot and nothing is left unexplained".
 */
export function botFileOwnership(
  evidence: WorkspaceFileAttribution | undefined,
  botId: string,
): BotOwnership {
  const proven = provenCandidates(evidence);
  if (!evidence || !proven.some((candidate) => candidate.botId === botId)) return "unattributed";
  if (evidence.unmatchedChanges === 0 && proven.every((candidate) => candidate.botId === botId)) return "owned";
  return "shared";
}

/** Decision for a bot group: commit everything, commit the owned subset, or review. */
export function botGroupAction(
  fileKeys: string[],
  attributionByKey: Record<string, WorkspaceFileAttribution>,
  botId: string,
): Extract<DecisionAction, "commit-bot" | "commit-safe" | "review"> {
  const owned = fileKeys.filter((key) => botFileOwnership(attributionByKey[key], botId) === "owned").length;
  if (owned === 0) return "review";
  return owned === fileKeys.length ? "commit-bot" : "commit-safe";
}
