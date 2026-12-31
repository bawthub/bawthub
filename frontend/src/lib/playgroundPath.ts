/** Address of the bots Playground page. Shared by the bell UI and the server. */
export const PLAYGROUND_PATH = "/media/playground";

/** Where it used to be. Old messages, cards and pushes still link here. */
const OLD_PLAYGROUND_PATHS = ["/bots/playground", "/chat/playground"];

/** The Playground's parameter naming one artifact to open (TASK-3034). */
export const PLAYGROUND_OPEN_PARAM = "open";

const ARTIFACT_ID_RE = /^pg_[0-9A-Za-z]{10,40}$/;

export const isArtifactId = (id: string) => ARTIFACT_ID_RE.test(id);

/** App path that opens one artifact; playground_send's receipt carries it. */
export function playgroundArtifactPath(id: string): string {
  return `${PLAYGROUND_PATH}?${PLAYGROUND_OPEN_PARAM}=${encodeURIComponent(id)}`;
}

/** The artifact a same-origin link opens, or null. */
export function artifactIdFromLink(
  href: string,
  // globalThis, not window: the server tsconfig (no DOM lib) imports this file.
  currentUrl = (globalThis as { location?: { href?: string } }).location?.href ?? "http://localhost/",
): string | null {
  let url: URL;
  let current: URL;
  try {
    url = new URL(href, currentUrl);
    current = new URL(currentUrl);
  } catch {
    return null;
  }
  if (url.origin !== current.origin || ![PLAYGROUND_PATH, ...OLD_PLAYGROUND_PATHS].includes(url.pathname.replace(/\/$/, ""))) return null;
  return playgroundArtifactIdFrom(url.searchParams);
}

/** The artifact id a Playground deep link names, or null. */
export function playgroundArtifactIdFrom(params: URLSearchParams): string | null {
  const id = params.get(PLAYGROUND_OPEN_PARAM)?.trim() ?? "";
  return isArtifactId(id) ? id : null;
}
