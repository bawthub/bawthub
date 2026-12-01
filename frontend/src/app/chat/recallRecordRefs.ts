/**
 * Who wrote a recalled record and which task it belongs to (TASK-1519).
 * React-free so parsers and tests can use it.
 */

/**
 * Who wrote a record, from the server-recorded speaker. `bot:<slug>` names a
 * delivering bot; `assistant` is the bot whose conversation it is; other
 * roles are shown as words.
 */
export function speakerParty(speaker: string | undefined, sourceBot: string | undefined):
  { kind: "bot"; slug: string } | { kind: "role"; label: string } | null {
  if (!speaker) return null;
  if (speaker.startsWith("bot:") && speaker.length > 4) return { kind: "bot", slug: speaker.slice(4) };
  if (speaker === "assistant") return sourceBot ? { kind: "bot", slug: sourceBot } : { kind: "role", label: "Assistant" };
  if (speaker === "user") return { kind: "role", label: "User" };
  return { kind: "role", label: speaker.charAt(0).toUpperCase() + speaker.slice(1) };
}

/** Task part ids (`TASK-12#review:…`) open their task. */
export function taskRef(id: string): string | null {
  const ref = id.split("#", 1)[0];
  return /^TASK-\d+$/.test(ref) ? ref : null;
}

/** Recall sources whose records belong to a task: task fields and task reviews/steps. */
const TASK_SOURCES: ReadonlySet<string> = new Set(["tasks", "task_details"]);

/** The task a recalled record belongs to, or null when its source isn't task-backed. */
export function recordTaskRef(source: string, id: string): string | null {
  return TASK_SOURCES.has(source) ? taskRef(id) : null;
}
