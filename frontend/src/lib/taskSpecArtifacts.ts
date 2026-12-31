/**
 * TASK-3558: Playground artifacts a task names as its design spec (an approved
 * mockup, a reference page). Stored on AgentTask.specArtifacts as a JSON array
 * of {id, revision?, caption?, approved_by?}: the artifact id, optionally the
 * revision the spec was approved at, a few words saying what it shows, and
 * whether the yes was the user's own. The card links
 * each to the Playground; a coder pulls the exact file with
 * `bh-playground pull <id> [--revision N]`.
 * Shared by the Hono server (validation, locked add/remove) and the task UI.
 */

export interface SpecArtifact {
  /** Playground artifact id, e.g. "pg_01MA7D2NAK5ECDVZE3JREFK3K5". */
  id: string;
  /** The revision the spec names; absent = the artifact as it is now. */
  revision?: number;
  /** Plain words saying what it shows, e.g. "Approved settings mockup". */
  caption?: string;
  /** The user said yes to this revision, in chat or on a call; absent = whoever attached it approved it (TASK-4946). */
  approved_by?: "user";
}

export interface SpecArtifactsEdit {
  add: SpecArtifact[];
  /** Artifact ids to drop. */
  remove: string[];
}

export const SPEC_ARTIFACTS_MAX = 12;
export const SPEC_ARTIFACT_CAPTION_MAX = 160;
const ARTIFACT_ID_RE = /^pg_[0-9A-Za-z]{10,40}$/;

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

function parseOne(item: unknown, at: string): Result<SpecArtifact> {
  // A bare id string is the common case.
  if (typeof item === "string") item = { id: item };
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return { ok: false, error: `${at} must be a Playground id or {id, revision?, caption?}` };
  }
  const { id, revision, caption, approved_by: approvedBy, ...rest } = item as Record<string, unknown>;
  if (Object.keys(rest).length) return { ok: false, error: `${at} has unknown fields: ${Object.keys(rest).join(", ")}` };
  const cleanId = typeof id === "string" ? id.trim() : "";
  if (!ARTIFACT_ID_RE.test(cleanId)) return { ok: false, error: `${at}.id must be a Playground artifact id (pg_…)` };
  const out: SpecArtifact = { id: cleanId };
  if (revision !== undefined && revision !== null) {
    if (!Number.isInteger(revision) || (revision as number) < 1) return { ok: false, error: `${at}.revision must be a positive integer` };
    out.revision = revision as number;
  }
  if (caption !== undefined && caption !== null) {
    if (typeof caption !== "string") return { ok: false, error: `${at}.caption must be a string` };
    const clean = caption.trim();
    if (clean.length > SPEC_ARTIFACT_CAPTION_MAX) return { ok: false, error: `${at}.caption must be at most ${SPEC_ARTIFACT_CAPTION_MAX} characters` };
    if (clean) out.caption = clean;
  }
  if (approvedBy !== undefined && approvedBy !== null) {
    if (approvedBy !== "user" || !out.revision) return { ok: false, error: `${at}.approved_by can only be "user", with the revision they approved` };
    out.approved_by = approvedBy;
  }
  return { ok: true, value: out };
}

function parseList(value: unknown, field: string): Result<SpecArtifact[]> {
  if (!Array.isArray(value)) return { ok: false, error: `${field} must be an array of Playground ids or {id, revision?, caption?}` };
  const list: SpecArtifact[] = [];
  for (const [index, item] of value.entries()) {
    const parsed = parseOne(item, `${field}[${index}]`);
    if (!parsed.ok) return parsed;
    // One entry per artifact: the later one wins.
    const at = list.findIndex((a) => a.id === parsed.value.id);
    if (at >= 0) list[at] = parsed.value;
    else list.push(parsed.value);
  }
  if (list.length > SPEC_ARTIFACTS_MAX) return { ok: false, error: `${field} allows at most ${SPEC_ARTIFACTS_MAX} artifacts` };
  return { ok: true, value: list };
}

/** Validate a request's specArtifacts (replace semantics). */
export function parseSpecArtifacts(value: unknown): Result<SpecArtifact[]> {
  return parseList(value, "specArtifacts");
}

/**
 * Reads `specArtifactsAdd` / `specArtifactsRemove` from a PATCH body; undefined
 * when neither is given. Applied to the list held under the row lock, so
 * concurrent adds all land.
 */
export function parseSpecArtifactsEdit(body: {
  specArtifacts?: unknown; specArtifactsAdd?: unknown; specArtifactsRemove?: unknown;
}): Result<SpecArtifactsEdit | undefined> {
  const { specArtifacts, specArtifactsAdd, specArtifactsRemove } = body;
  if (specArtifactsAdd === undefined && specArtifactsRemove === undefined) return { ok: true, value: undefined };
  if (specArtifacts !== undefined) {
    return { ok: false, error: "specArtifacts replaces the list; send it or specArtifactsAdd/specArtifactsRemove, not both" };
  }
  const add = specArtifactsAdd === undefined ? { ok: true as const, value: [] } : parseList(specArtifactsAdd, "specArtifactsAdd");
  if (!add.ok) return add;
  let remove: string[] = [];
  if (specArtifactsRemove !== undefined) {
    if (!Array.isArray(specArtifactsRemove) || !specArtifactsRemove.every((id) => typeof id === "string" && ARTIFACT_ID_RE.test(id.trim()))) {
      return { ok: false, error: "specArtifactsRemove must be an array of Playground artifact ids (pg_…)" };
    }
    remove = specArtifactsRemove.map((id: string) => id.trim());
  }
  const overlap = add.value.find((a) => remove.includes(a.id));
  if (overlap) return { ok: false, error: `${overlap.id} is in both specArtifactsAdd and specArtifactsRemove` };
  return { ok: true, value: { add: add.value, remove } };
}

/**
 * The list after the edit: removed ids dropped, an added id already listed
 * updated in place (new revision or caption), new ones appended. Null when
 * nothing changes; an error when the result would exceed the cap.
 */
export function applySpecArtifactsEdit(current: readonly SpecArtifact[], edit: SpecArtifactsEdit): Result<SpecArtifact[] | null> {
  const remove = new Set(edit.remove);
  const next = current.filter((a) => !remove.has(a.id));
  for (const item of edit.add) {
    const at = next.findIndex((a) => a.id === item.id);
    if (at >= 0) next[at] = item;
    else next.push(item);
  }
  if (next.length > SPEC_ARTIFACTS_MAX) return { ok: false, error: `A task lists at most ${SPEC_ARTIFACTS_MAX} spec artifacts` };
  return { ok: true, value: JSON.stringify(next) === JSON.stringify(current) ? null : next };
}

/** A stored value read for display: the valid entries, anything malformed dropped. */
export function readSpecArtifacts(value: unknown): SpecArtifact[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = parseOne(item, "specArtifacts");
    return parsed.ok ? [parsed.value] : [];
  });
}
