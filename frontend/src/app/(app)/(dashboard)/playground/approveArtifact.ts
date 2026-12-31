/**
 * TASK-3801: one-tap approval of a Playground artifact. The message goes to
 * the bot first and the approval is recorded only once it was delivered, so
 * "Approved" never shows for something that didn't send.
 *
 * Progress is kept per artifact revision, outside any component: a double tap,
 * or the same artifact on its row and its chat card, still sends once.
 */
import { create } from "zustand";
import { RequestError } from "@/lib/requestError";
import { revisionOf, type PlaygroundArtifact } from "./api";
import { approvalMessage } from "./artifactReply";

type Artifact = Pick<PlaygroundArtifact, "id" | "title" | "revision" | "task_id" | "approved_revisions" | "approvals">;

/** `sent`: delivered, but recording it failed; the next tap only records. */
export type ApprovalStep = "busy" | "sent" | "approved";

/** Names one revision of one artifact. */
export const keyOf = (artifact: Pick<Artifact, "id" | "revision">) => `${artifact.id}:${revisionOf(artifact)}`;

export const useApprovals = create<{
  steps: Record<string, ApprovalStep | undefined>;
  /** Comments typed but not sent yet (TASK-4112): closing the popup to look at the artifact keeps them. */
  comments: Record<string, string | undefined>;
}>(() => ({ steps: {}, comments: {} }));

const setStep = (key: string, step: ApprovalStep | undefined) =>
  useApprovals.setState(({ steps }) => ({ steps: { ...steps, [key]: step } }));

export const setComment = (key: string, comment: string | undefined) =>
  useApprovals.setState(({ comments }) => ({ comments: { ...comments, [key]: comment } }));

/** This revision's state: what the server recorded, else what this window is doing. */
export function approvalOf(artifact: Artifact, steps: Record<string, ApprovalStep | undefined>): ApprovalStep | undefined {
  return artifact.approved_revisions?.includes(revisionOf(artifact)) ? "approved" : steps[keyOf(artifact)];
}

/**
 * Who approved this revision, in words: "you", a bot's name, or null when it
 * isn't known (approved before names were kept). One just approved here is yours.
 */
export function approverName(artifact: Artifact, nameOf: (slug: string) => string): string | null {
  const by = artifact.approvals?.find((entry) => entry.revision === revisionOf(artifact))?.by;
  if (by) return by === "user" ? "you" : nameOf(by);
  if (artifact.approved_revisions?.includes(revisionOf(artifact))) return null;
  return useApprovals.getState().steps[keyOf(artifact)] === "approved" ? "you" : null;
}

export type ApproveDeps = {
  /** The artifact as the server has it now, with `can_approve`; null when it can't be read. */
  look: (id: string) => Promise<Pick<PlaygroundArtifact, "can_approve"> | null>;
  send: (body: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  record: (id: string, revision: number) => Promise<unknown>;
};

/** Refused for good (not allowed, deleted), as against signed out, too slow or too many. */
const isFinal = (error: unknown) => error instanceof RequestError
  && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status);

/**
 * Check it may be approved, send (with this revision's comment, if any), then
 * record. The check comes first because a sent message can't be taken back.
 * Resolves to an error to show, or null (also when there was nothing to do).
 */
export async function approveArtifact(artifact: Artifact, { look, send, record }: ApproveDeps): Promise<string | null> {
  const key = keyOf(artifact);
  const step = approvalOf(artifact, useApprovals.getState().steps);
  if (step === "busy" || step === "approved") return null;
  setStep(key, "busy");
  if (step !== "sent") {
    const current = await look(artifact.id).catch(() => null);
    if (!current || current.can_approve === false) {
      setStep(key, undefined);
      return current ? "This account can't approve Playground items, so nothing was sent."
        : "Couldn't reach this item, so nothing was sent. Try again.";
    }
    const result = await send(approvalMessage(artifact, useApprovals.getState().comments[key]))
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
  } catch (error) {
    setStep(key, "sent");
    if (isFinal(error)) return "Your approval was sent, but it can't be saved here.";
    return "Your approval was sent, but it couldn't be saved here. Tap again to save it; it won't be sent twice.";
  } finally {
    setComment(key, undefined); // delivered; cleared last so the open popup never blanks mid-send
  }
}
