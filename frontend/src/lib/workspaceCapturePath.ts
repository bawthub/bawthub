// Product paths for the same mounted checkout volume in the app and agent.
export const DEFAULT_CAPTURE_ROOTS = ["/repos", "/home/bridge/dev", "~/dev"] as const;

/** Translate a recorded path, never a display label, into a mounted-file path. */
export function mountedCapturePath(rawPath: string, roots: readonly string[] = DEFAULT_CAPTURE_ROOTS): string | null {
  for (const root of roots) {
    const prefix = `${root.replace(/\/+$/, "")}/`;
    if (!rawPath.startsWith(prefix)) continue;
    const relative = rawPath.slice(prefix.length);
    if (!relative.includes("\\") && !relative.includes("\0") && relative.split("/").every((part) => part && part !== "." && part !== ".." && part !== ".git")) return relative;
  }
  return null;
}
