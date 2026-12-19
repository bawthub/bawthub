/**
 * TASK-3493: feedback on a Playground artifact names it, so the bot that
 * reads it knows which artifact and which version the user looked at and can
 * `bh-playground pull <id> --revision <n>` exactly that one.
 */
import { revisionOf, type PlaygroundArtifact } from "./api";

type Ref = Pick<PlaygroundArtifact, "id" | "title" | "revision">;

/** One plain line ending in a newline, so the user keeps typing under it. */
export function artifactReference(artifact: Ref): string {
  const title = artifact.title.replace(/\s+/g, " ").trim() || "Untitled";
  return `Re: "${title}" (Playground ${artifact.id} v${revisionOf(artifact)})\n`;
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
