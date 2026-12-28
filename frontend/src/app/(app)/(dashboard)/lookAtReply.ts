/**
 * TASK-4278: Reply on a "Look at" line. It puts the line in the message box of
 * the bot that added it and opens that chat; the user asks and sends himself.
 */
import { lookAtFullText, lookAtTaskRef, type LookAtItem } from "@/lib/lookAt";
import { artifactIdFromLink } from "@/lib/playgroundPath";
import type { PlaygroundArtifact } from "./playground/api";
import { artifactReference } from "./playground/artifactReply";

/** Longest a tap waits for a Playground item's version before it goes on without it. */
const LOOKUP_MS = 1500;

/** The line as the bot reads it: what it says, and its card or link when it has one. */
export function lineReference(item: Pick<LookAtItem, "text" | "ask" | "link">): string {
  const about = lookAtTaskRef(item.link) ?? item.link;
  return `Re: "${lookAtFullText(item)}"${about ? ` (${about})` : ""}\n`;
}

/** A Playground line names the exact version, like Reply in the Playground; when that fails or is slow, the line's own text and link. */
export async function lookAtReference(
  item: Pick<LookAtItem, "text" | "ask" | "link">,
  look: (id: string) => Promise<PlaygroundArtifact | null>,
): Promise<string> {
  const id = item.link ? artifactIdFromLink(item.link) : null;
  if (!id) return lineReference(item);
  const artifact = await Promise.race([
    look(id).catch(() => null),
    new Promise<null>((resolve) => setTimeout(resolve, LOOKUP_MS, null)),
  ]);
  return artifact ? artifactReference(artifact) : lineReference(item);
}
