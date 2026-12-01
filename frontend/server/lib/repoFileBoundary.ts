import path from "node:path";
import fs from "node:fs/promises";

/** Separator-aware containment, shared by Git and filesystem readers. */
export function pathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function resolveRootPath(root: string, relative: string): string | null {
  if (relative.includes("\0") || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) return null;
  const candidate = path.resolve(root, relative);
  return pathInside(path.resolve(root), candidate) ? candidate : null;
}

export async function realPathInside(root: string, candidate: string): Promise<string | null> {
  try {
    const [realRoot, realCandidate] = await Promise.all([fs.realpath(root), fs.realpath(candidate)]);
    return pathInside(realRoot, realCandidate) ? realCandidate : null;
  } catch {
    return null;
  }
}
