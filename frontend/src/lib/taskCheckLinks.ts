/**
 * TASK-1422: "Where to look". The pages a person opens to check a task's
 * change, each with a few plain-language steps. Stored on AgentTask.checkLinks
 * (JSON array). Paths are app-relative so the same task opens on whichever
 * origin the reader is using, and no host ever lands in task data.
 * Shared by the Hono server (validation, the REVIEW entry rule) and the task
 * UI (reading stored rows defensively).
 */

export interface CheckLink {
  /** Plain words naming the place, e.g. "Approvals → edit an operation". */
  label: string;
  /** App-relative path: starts with one "/", no scheme or host. */
  path: string;
  /** 1–4 short checks, e.g. "Press Escape; the editor closes". */
  steps: string[];
}

export const CHECK_LINKS_MAX = 8;
export const CHECK_LINK_STEPS_MAX = 4;
export const CHECK_LINK_LABEL_MAX = 120;
export const CHECK_LINK_STEP_MAX = 240;
export const CHECK_LINK_PATH_MAX = 500;

export type CheckLinksResult = { ok: true; links: CheckLink[] } | { ok: false; error: string };

const PROBE_ORIGIN = "http://check-links.invalid";

/** Whether `path` is an app-relative path that cannot leave the current origin. */
export function isAppRelativePath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  // Browsers treat "\" as "/" ("/\host" is protocol-relative); no whitespace or controls.
  if (/[\\\s]/.test(path) || [...path].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) return false;
  // Invisible format characters (zero-width, bidi overrides) make a link read differently than it goes.
  if (/\p{Cf}/u.test(path)) return false;
  // No "." or ".." segments (plain or percent-encoded): the stored path is the page it opens.
  const pathname = path.split(/[?#]/, 1)[0];
  if (pathname.split("/").some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment))) return false;
  try {
    return new URL(path, PROBE_ORIGIN).origin === PROBE_ORIGIN;
  } catch {
    return false;
  }
}

function text(value: unknown, field: string, max: number): string | { error: string } {
  if (typeof value !== "string" || !value.trim()) return { error: `${field} must be a non-empty string` };
  const trimmed = value.trim();
  if (trimmed.length > max) return { error: `${field} must be at most ${max} characters` };
  return trimmed;
}

/** Validate a request's checkLinks (replace semantics). Strings are trimmed. */
export function parseCheckLinks(value: unknown): CheckLinksResult {
  if (!Array.isArray(value)) return { ok: false, error: "checkLinks must be an array of {label, path, steps}" };
  if (value.length > CHECK_LINKS_MAX) return { ok: false, error: `checkLinks allows at most ${CHECK_LINKS_MAX} links` };
  const links: CheckLink[] = [];
  for (const [index, item] of value.entries()) {
    const at = `checkLinks[${index}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: `${at} must be an object: {label, path, steps}` };
    const { label, path, steps, ...rest } = item as Record<string, unknown>;
    if (Object.keys(rest).length) return { ok: false, error: `${at} has unknown fields: ${Object.keys(rest).join(", ")}` };
    const cleanLabel = text(label, `${at}.label`, CHECK_LINK_LABEL_MAX);
    if (typeof cleanLabel !== "string") return { ok: false, ...cleanLabel };
    const cleanPath = text(path, `${at}.path`, CHECK_LINK_PATH_MAX);
    if (typeof cleanPath !== "string") return { ok: false, ...cleanPath };
    if (!isAppRelativePath(cleanPath)) {
      return { ok: false, error: `${at}.path must be an app-relative path starting with "/" (no scheme or host), e.g. "/tasks/board"` };
    }
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > CHECK_LINK_STEPS_MAX) {
      return { ok: false, error: `${at}.steps must list 1–${CHECK_LINK_STEPS_MAX} short checks` };
    }
    const cleanSteps: string[] = [];
    for (const [stepIndex, step] of steps.entries()) {
      const clean = text(step, `${at}.steps[${stepIndex}]`, CHECK_LINK_STEP_MAX);
      if (typeof clean !== "string") return { ok: false, ...clean };
      cleanSteps.push(clean);
    }
    links.push({ label: cleanLabel, path: cleanPath, steps: cleanSteps });
  }
  return { ok: true, links };
}

/** A stored value read for display: the valid links, anything malformed dropped. */
export function readCheckLinks(value: unknown): CheckLink[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = parseCheckLinks([item]);
    return parsed.ok ? parsed.links : [];
  });
}
