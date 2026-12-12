/** Address of the bots Playground page. Shared by the bell UI and the server. */
export const PLAYGROUND_PATH = "/bots/playground";

/** The Playground's parameter naming one artifact to open (TASK-3034). */
export const PLAYGROUND_OPEN_PARAM = "open";

const ARTIFACT_ID_RE = /^pg_[0-9A-Za-z]{10,40}$/;

/** App path that opens one artifact; playground_send's receipt carries it. */
export function playgroundArtifactPath(id: string): string {
  return `${PLAYGROUND_PATH}?${PLAYGROUND_OPEN_PARAM}=${encodeURIComponent(id)}`;
}

/** The in-app path of a same-origin link that opens one artifact, or null. */
export function playgroundArtifactLinkPath(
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
  if (url.origin !== current.origin || url.pathname.replace(/\/$/, "") !== PLAYGROUND_PATH) return null;
  const id = playgroundArtifactIdFrom(url.searchParams);
  return id ? playgroundArtifactPath(id) : null;
}

/** The artifact id a Playground deep link names, or null. */
export function playgroundArtifactIdFrom(params: URLSearchParams): string | null {
  const id = params.get(PLAYGROUND_OPEN_PARAM)?.trim() ?? "";
  return ARTIFACT_ID_RE.test(id) ? id : null;
}
