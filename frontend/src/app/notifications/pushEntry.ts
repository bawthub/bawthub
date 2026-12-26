/**
 * Phone-push bell entries (TASK-2002): rows llm-bawt records after a
 * notify_user push reaches a phone. Client-safe helpers for the bell.
 */
import { artifactIdFromLink, isArtifactId } from "@/lib/playgroundPath";

type PushMetadata = { type?: unknown; link?: unknown; artifactId?: unknown } | null | undefined;

// A backslash or control character can turn "/\\host" into another origin.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\\\u0000-\u001f\u007f]/;

export function isPushEntry(metadata: PushMetadata): boolean {
  return metadata?.type === "push";
}

/** The in-app path a push linked to, or null; never another origin. */
export function pushEntryLink(metadata: PushMetadata): string | null {
  if (!isPushEntry(metadata)) return null;
  const link = metadata?.link;
  return typeof link === "string" && link.startsWith("/") && !link.startsWith("//") &&
    !UNSAFE.test(link) ? link : null;
}

/** Where a Playground arrival entry without an item opens (TASK-2190); fixed, never from metadata. */
export { PLAYGROUND_PATH } from "@/lib/playgroundPath";

export function isPlaygroundEntry(metadata: PushMetadata): boolean {
  return metadata?.type === "playground";
}

/** The Playground item an entry is about, opened as a popup in place; null when none. */
export function entryArtifactId(metadata: PushMetadata): string | null {
  const link = pushEntryLink(metadata);
  if (link) return artifactIdFromLink(link);
  const id = isPlaygroundEntry(metadata) ? metadata?.artifactId : null;
  return typeof id === "string" && isArtifactId(id) ? id : null;
}

/** Where a new-release entry opens (TASK-2532); fixed, never from metadata. */
export const UPDATES_PATH = "/settings/updates";

export function isReleaseUpdateEntry(metadata: PushMetadata): boolean {
  return metadata?.type === "release_update";
}
