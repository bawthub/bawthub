/**
 * TASK-3493: feedback on a Playground artifact names it, so the bot that
 * reads it knows which artifact and which version the user looked at and can
 * `bh-playground pull <id> --revision <n>` exactly that one.
 * TASK-3631: it also names the artifact's card, when it has one.
 */
import { revisionOf, type PlaygroundArtifact } from "./api";

type Ref = Pick<PlaygroundArtifact, "id" | "title" | "revision"> & { task_id?: string | null };

/** `"title" (TASK-N · Playground pg_… vN)`: exactly the version the user is looking at. */
function nameOf(artifact: Ref): string {
  const title = artifact.title.replace(/\s+/g, " ").trim() || "Untitled";
  const task = artifact.task_id ? `${artifact.task_id} · ` : "";
  return `"${title}" (${task}Playground ${artifact.id} v${revisionOf(artifact)})`;
}

/** One plain line ending in a newline, so the user keeps typing under it. */
export function artifactReference(artifact: Ref): string {
  return `Re: ${nameOf(artifact)}\n`;
}

/** TASK-3801: what the thumbs up sends, with the user's comment under it (TASK-4112). */
export function approvalMessage(artifact: Ref, comment = ""): string {
  const approved = `Approved: ${nameOf(artifact)}. Build this version.`;
  return comment.trim() ? `${approved}\n\n${comment.trim()}` : approved;
}

/**
 * The chat draft with the reference on top. A draft that already holds this
 * exact reference is left alone; any other draft is kept under it.
 */
export function draftWithReference(draft: string, artifact: Ref): string {
  const reference = artifactReference(artifact);
  if (draft.includes(reference.trim())) return draft;
  return draft.trim() ? `${reference}${draft}` : reference;
}

const LEADING_REFERENCE = /^(Re: "[^\n]*\(([^\n]* · )?Playground pg_[0-9A-Za-z]+ v\d+\))\n(?:[ \t]*\n)+/;

/** Blank lines pasted under a leading reference collapse, so the text follows it directly. */
export function tidyReferenceGap(text: string): string {
  return text.replace(LEADING_REFERENCE, "$1\n");
}
