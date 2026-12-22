/**
 * TASK-3801: one-tap approval of a Playground artifact. The message goes to
 * the bot first and the approval is recorded only once it was delivered, so
 * "Approved" never shows for something that didn't send.
 *
 * Progress is kept per artifact revision, outside any component: a double tap,
 * or the same artifact on its row and its chat card, still sends once.
 */
import { create } from "zustand";
import { revisionOf, type PlaygroundArtifact } from "./api";
import { approvalMessage } from "./artifactReply";

type Artifact = Pick<PlaygroundArtifact, "id" | "title" | "revision" | "task_id" | "approved_revisions">;

/** `sent`: delivered, but recording it failed; the next tap only records. */
export type ApprovalStep = "busy" | "sent" | "approved";

const keyOf = (artifact: Artifact) => `${artifact.id}:${revisionOf(artifact)}`;

export const useApprovals = create<{ steps: Record<string, ApprovalStep | undefined> }>(() => ({ steps: {} }));

const setStep = (key: string, step: ApprovalStep | undefined) =>
  useApprovals.setState(({ steps }) => ({ steps: { ...steps, [key]: step } }));

/** This revision's state: what the server recorded, else what this window is doing. */
export function approvalOf(artifact: Artifact, steps: Record<string, ApprovalStep | undefined>): ApprovalStep | undefined {
  return artifact.approved_revisions?.includes(revisionOf(artifact)) ? "approved" : steps[keyOf(artifact)];
}

export type ApproveDeps = {
  send: (body: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  record: (id: string, revision: number) => Promise<unknown>;
};

/** Send, then record. Resolves to an error to show, or null (also when there was nothing to do). */
export async function approveArtifact(artifact: Artifact, { send, record }: ApproveDeps): Promise<string | null> {
  const key = keyOf(artifact);
  const step = approvalOf(artifact, useApprovals.getState().steps);
  if (step === "busy" || step === "approved") return null;
  setStep(key, "busy");
  if (step !== "sent") {
    const result = await send(approvalMessage(artifact))
      .catch((error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : "Couldn't send the approval." }));
    if (!result.ok) {
      setStep(key, undefined);
      return result.message;
    }
  }
  try {
    await record(artifact.id, revisionOf(artifact));
    setStep(key, "approved");
    return null;
  } catch {
    setStep(key, "sent");
    return "Your approval was sent, but it couldn't be saved here. Tap again to save it; it won't be sent twice.";
  }
}
