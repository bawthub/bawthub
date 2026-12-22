/**
 * Which recorded turns made each uncommitted change, for one user (TASK-3722).
 *
 * A file is matched once per exact version, so opening the page or editing one
 * file never re-reads the others. Task links are resolved again every time the
 * rows are built, because a turn can be linked after its edit was matched.
 */
import type { WorkspaceFileAttribution, WorkspaceProvenanceResponse, WorkspaceTask } from "../../../src/app/(app)/(dashboard)/repos/workspace/types";
import { mapLimit } from "../mapLimit";
import { prisma } from "../prisma";
import { resolveLlmUrl } from "../llmUrl";
import { resolveTaskAssociationsBatch, type TaskAssociationResolution } from "../taskConversationStore";
import { workspaceLineChanges } from "../workspaceDiffChanges";
import type { RepoDiffData } from "../../routes/repos";

const LOOKBACK_HOURS = 168;
const BATCH_FILES = 50;
/** Matched before the answer is published and the list read again, so a dumped-in folder holds up nothing else. */
const PASS_FILES = 500;
const DIFF_CONCURRENCY = 8;
/** The matcher refuses files past these; they are sent as cut short instead. */
const MAX_CHANGES = 20_000;
const MAX_LINE = 32_768;
/** A turn's record can land just after its write: look again this soon after an edit. */
const RETRY_MS = [3_000, 15_000, 60_000];
const FRESH_MS = 2 * 60_000;

type Candidate = Omit<WorkspaceFileAttribution["candidates"][number], "taskAssociation">;
type Turn = WorkspaceProvenanceResponse["turns"][number];

export type MatchedFile = {
  ownership: WorkspaceFileAttribution["ownership"];
  unmatchedChanges: number;
  candidates: Candidate[];
};

export type MatchTarget = {
  key: string;
  version: string;
  mtime: number | null;
  treeId: string;
  repoKey: string;
  aliases: string[];
  path: string;
  staged: boolean;
  status: string;
  read(): Promise<RepoDiffData>;
};

type Entry = {
  version: string;
  /** null: matching failed or could not see every record. */
  match: MatchedFile | null;
  tries: number;
  at: number;
  /** From the saved snapshot (no prompts): shown, then matched again. */
  restored?: true;
};

type UpstreamCandidate = {
  turn_id: string; trigger_message_id: string | null; bot_id: string | null; session_id?: string | null;
  created_at: string; confidence: Candidate["confidence"]; matched_changes: number; dirty_changes: number;
  candidate_changes: number; dirty_coverage: number; candidate_coverage: number; dirty_hunks: number[];
  exact_transition: boolean; final_snapshot: boolean; prompt: string | null; truncated: boolean;
};
type Upstream = {
  files: Array<{
    repo_id: string; path: string; staged: boolean;
    ownership: MatchedFile["ownership"]; unmatched_changes: number; candidates: UpstreamCandidate[];
  }>;
  truncated: boolean;
};

const toCandidate = (candidate: UpstreamCandidate): Candidate => ({
  turnId: candidate.turn_id,
  triggerMessageId: candidate.trigger_message_id,
  botId: candidate.bot_id,
  sessionId: candidate.session_id ?? null,
  createdAt: candidate.created_at,
  confidence: candidate.confidence,
  matchedChanges: candidate.matched_changes,
  dirtyChanges: candidate.dirty_changes,
  candidateChanges: candidate.candidate_changes,
  dirtyCoverage: candidate.dirty_coverage,
  candidateCoverage: candidate.candidate_coverage,
  dirtyHunks: candidate.dirty_hunks,
  exactTransition: candidate.exact_transition,
  finalSnapshot: candidate.final_snapshot,
  prompt: candidate.prompt,
  truncated: candidate.truncated,
});

async function toInput(target: MatchTarget) {
  // A symlink or a file that just went away has no text to match.
  const diff = await target.read().catch((): RepoDiffData => ({ oldText: "", newText: "", binary: true, truncated: true }));
  const changes = diff.binary ? [] : workspaceLineChanges(diff.oldText, diff.newText);
  const fits = changes.filter((change) => change.text.length <= MAX_LINE).slice(0, MAX_CHANGES);
  return {
    repo_id: target.treeId,
    repo_key: target.repoKey,
    repo_aliases: target.aliases,
    path: target.path,
    staged: target.staged,
    status: target.status,
    old_text: diff.oldText,
    new_text: diff.newText,
    binary: diff.binary,
    truncated: diff.truncated || fits.length < changes.length,
    changes: fits,
  };
}

async function matchBatch(userId: string, targets: MatchTarget[]): Promise<Array<MatchedFile | null>> {
  const response = await fetch(`${await resolveLlmUrl()}/v1/workspace-provenance`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      user_id: userId,
      status_fingerprint: "repo-work",
      lookback_hours: LOOKBACK_HOURS,
      files: await mapLimit(targets, DIFF_CONCURRENCY, toInput),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`turn records answered ${response.status}`);
  const upstream = await response.json() as Upstream;
  const byKey = new Map(upstream.files.map((file) => [`${file.repo_id}\0${file.staged}\0${file.path}`, file]));
  return targets.map((target) => {
    const file = byKey.get(`${target.treeId}\0${target.staged}\0${target.path}`);
    // "No match" out of a cut-short list of records proves nothing.
    if (!file || (upstream.truncated && !file.candidates.length)) return null;
    return { ownership: file.ownership, unmatchedChanges: file.unmatched_changes, candidates: file.candidates.map(toCandidate) };
  });
}

const settled = (entry: Entry) => Boolean(entry.match && entry.match.candidates.length && entry.match.unmatchedChanges === 0);

export class UserAttribution {
  private entries = new Map<string, Entry>();

  constructor(private readonly userId: string, private readonly match = matchBatch) {}

  /** The last answer for this file. While a newer version is matched, that answer stands. */
  get(key: string): { state: "checking" | "unavailable" } | ({ state: "matched" } & MatchedFile) {
    const entry = this.entries.get(key);
    if (!entry) return { state: "checking" };
    return entry.match ? { state: "matched", ...entry.match } : { state: "unavailable" };
  }

  private due(target: MatchTarget, now: number): boolean {
    const entry = this.entries.get(target.key);
    if (!entry || entry.version !== target.version || entry.restored) return true;
    const wait = this.retryIn(target, entry, now);
    return wait !== null && wait <= 0;
  }

  private retryIn(target: MatchTarget, entry: Entry, now: number): number | null {
    if (settled(entry) || entry.tries > RETRY_MS.length) return null;
    // An old edit with no match has none; only failures and fresh edits are looked up again.
    if (entry.match && now - (target.mtime ?? 0) > FRESH_MS + RETRY_MS[2]) return null;
    return entry.at + RETRY_MS[entry.tries - 1] - now;
  }

  /** Matches what is new or due, latest edits first. Returns whether anything was matched, whether more is due now, and when to look again. */
  async update(targets: MatchTarget[], options: { retryFailed?: boolean } = {}): Promise<{ changed: boolean; more: boolean; retryIn: number | null }> {
    const live = new Set(targets.map((target) => target.key));
    for (const key of this.entries.keys()) if (!live.has(key)) this.entries.delete(key);
    if (options.retryFailed) {
      for (const entry of this.entries.values()) if (!entry.match) entry.version = "";
    }
    const waiting = targets.filter((target) => this.due(target, Date.now())).sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0));
    const due = waiting.slice(0, PASS_FILES);
    for (let index = 0; index < due.length; index += BATCH_FILES) {
      const batch = due.slice(index, index + BATCH_FILES);
      const found = await this.match(this.userId, batch).catch((error: unknown) => {
        console.warn(`repo work: matching ${batch.length} files failed: ${error instanceof Error ? error.message : "unknown error"}`);
        return batch.map(() => null);
      });
      batch.forEach((target, offset) => {
        const before = this.entries.get(target.key);
        this.entries.set(target.key, {
          version: target.version,
          match: found[offset],
          tries: before?.version === target.version && !before.restored ? before.tries + 1 : 1,
          at: Date.now(),
        });
      });
    }
    const now = Date.now();
    const waits = targets.flatMap((target) => {
      const entry = this.entries.get(target.key);
      const wait = entry ? this.retryIn(target, entry, now) : null;
      return wait === null ? [] : [Math.max(wait, 1_000)];
    });
    return { changed: due.length > 0, more: waiting.length > due.length, retryIn: waits.length ? Math.min(...waits) : null };
  }

  /** For the saved snapshot; prompts stay in the database. */
  save(): Array<[string, Entry]> {
    return [...this.entries].filter(([, entry]) => entry.match).map(([key, entry]) => [key, {
      ...entry,
      match: entry.match && { ...entry.match, candidates: entry.match.candidates.map((candidate) => ({ ...candidate, prompt: null })) },
    }]);
  }

  restore(saved: Array<[string, Entry]>): void {
    this.entries = new Map(saved.map(([key, entry]) => [key, { ...entry, restored: true }]));
  }

  turnRefs(): { turnIds: string[]; triggerMessageIds: string[] } {
    const candidates = [...this.entries.values()].flatMap((entry) => entry.match?.candidates ?? []);
    return {
      turnIds: [...new Set(candidates.map((candidate) => candidate.turnId))],
      triggerMessageIds: [...new Set(candidates.flatMap((candidate) => candidate.triggerMessageId ? [candidate.triggerMessageId] : []))],
    };
  }
}

export function turnsOf(candidates: ReadonlyArray<Candidate>): Turn[] {
  const turns = new Map(candidates.map((candidate) => [candidate.turnId, {
    turnId: candidate.turnId,
    triggerMessageId: candidate.triggerMessageId,
    botId: candidate.botId,
    sessionId: candidate.sessionId,
    createdAt: candidate.createdAt,
    prompt: candidate.prompt,
  }]));
  return [...turns.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

type PublicAssociation = WorkspaceFileAttribution["candidates"][number]["taskAssociation"];

function scoped(resolution: TaskAssociationResolution | undefined, userId: string): PublicAssociation {
  if (!resolution || resolution.status === "unassociated") return { status: "unassociated" };
  const tasks = [...new Map(resolution.matches.filter((match) => match.session.userId === userId)
    .map((match) => [match.task.id, match.task])).values()].sort((a, b) => a.shortId.localeCompare(b.shortId));
  if (!tasks.length) return { status: "unassociated" };
  return tasks.length === 1 ? { status: "unique", task: tasks[0] } : { status: "ambiguous", tasks };
}

/** Looks up each turn's task link: the turn itself first, then the message that started it. */
export async function taskLinks(userId: string, attribution: UserAttribution) {
  const refs = attribution.turnRefs();
  const found = await resolveTaskAssociationsBatch(refs);
  return (candidate: Pick<Candidate, "turnId" | "triggerMessageId">): PublicAssociation => {
    const byTurn = scoped(found.byTurnId[candidate.turnId.toLowerCase()] ?? found.byTurnId[candidate.turnId], userId);
    if (byTurn.status !== "unassociated" || !candidate.triggerMessageId) return byTurn;
    const message = candidate.triggerMessageId;
    return scoped(found.byTriggerMessageId[message.toLowerCase()] ?? found.byTriggerMessageId[message], userId);
  };
}

export async function loadTasks(shortIds: Iterable<string>, ids: Iterable<string>): Promise<WorkspaceTask[]> {
  const where = { OR: [{ shortId: { in: [...shortIds] } }, { id: { in: [...ids] } }] };
  return prisma.agentTask.findMany({
    where,
    select: {
      id: true, shortId: true, title: true, status: true, agentBotId: true,
      project: { select: { id: true, name: true, color: true } },
    },
  });
}
