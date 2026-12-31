// Task labels: free-form words anyone can put on a card, any number of them,
// with no list to set up first. One spelling is stored (lower case, single
// spaces), so "Bot Idea" and " bot  idea" are the same label. Shared by the
// server, every task view and the searches, so a label means the same
// everywhere. Pure.

export const MAX_LABEL_LENGTH = 50;

/** The stored spelling of a label, or "" when nothing is left of it. Quotes go: `label:"…"` uses them. */
export function normalizeLabel(raw: string): string {
  return raw.replace(/["“”]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Stored spellings of a list, each once, in the order given. */
export function normalizeLabels(raw: readonly string[]): string[] {
  return [...new Set(raw.map(normalizeLabel).filter(Boolean))];
}

export interface LabelEdit {
  add: readonly string[];
  remove: readonly string[];
}

/** A card's labels after an edit: removals first, additions at the end. Both sides are normalized. */
export function applyLabelEdit(current: readonly string[], edit: LabelEdit): string[] {
  const remove = new Set(normalizeLabels(edit.remove));
  return normalizeLabels([...current.filter((label) => !remove.has(label)), ...edit.add]);
}

export function hasLabel(task: { labels?: readonly string[] | null }, label: string): boolean {
  return !!task.labels?.includes(normalizeLabel(label));
}

// `label:name`, `label:"two words"`, and a quote still being typed.
const LABEL_TERM = /(^|\s)label:(?:"([^"]*)(?:"|$)|(\S*))/gi;

export interface LabelQuery {
  /** Every one of these must be on the task. */
  labels: string[];
  /** The search without its label terms. */
  text: string;
}

/** Split a search into its `label:` terms and the rest. A bare `label:` narrows nothing yet. */
export function parseLabelQuery(query: string): LabelQuery {
  const labels: string[] = [];
  const text = query.replace(LABEL_TERM, (_all, _lead: string, quoted?: string, word?: string) => {
    labels.push(quoted ?? word ?? "");
    return " ";
  });
  return labels.length ? { labels: normalizeLabels(labels), text: text.replace(/\s+/g, " ").trim() } : { labels, text: query };
}

/** `label:name`, quoted when the label has a space. */
export function labelTerm(label: string): string {
  return /\s/.test(label) ? `label:"${label}"` : `label:${label}`;
}

/** The label being typed at the end of a search ("" right after `label:`), or null. */
export function labelDraft(query: string): string | null {
  const match = /(?:^|\s)label:(?:"([^"]*)|([^\s"]*))$/i.exec(query);
  return match ? normalizeLabel(match[1] ?? match[2] ?? "") : null;
}

/** The search with the label being typed finished as `label`, ready for more words. */
export function completeLabelDraft(query: string, label: string): string {
  return query.replace(/(^|\s)label:(?:"[^"]*|[^\s"]*)$/i, (_all, lead: string) => `${lead}${labelTerm(label)} `);
}

/** The task views that filter by `?label=`. */
const LABEL_VIEWS = ["/tasks/board", "/tasks/all", "/tasks/projects"];

/**
 * Where clicking a label goes. A task view keeps its other filters, search and
 * place, and closes the open card; from anywhere else it is All Tasks with
 * every card that has it, finished ones too.
 */
export function labelHref(at: { pathname: string; search: string }, label: string): string {
  const view = LABEL_VIEWS.includes(at.pathname);
  const params = new URLSearchParams(view ? at.search : "status=all");
  params.delete("taskModal");
  params.set("label", label);
  return `${view ? at.pathname : "/tasks/all"}?${params}`;
}

/** The labels on these tasks, most used first. */
export function countLabels(tasks: readonly { labels?: readonly string[] }[]): LabelCount[] {
  const counts = new Map<string, number>();
  for (const task of tasks) for (const label of task.labels ?? []) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export interface LabelCount {
  label: string;
  count: number;
}

/** Labels to offer for what is typed: those starting with it, then those containing it. `known` is most used first. */
export function suggestLabels(known: readonly LabelCount[], typed: string, exclude: readonly string[] = [], limit = 8): LabelCount[] {
  const draft = normalizeLabel(typed);
  const open = known.filter(({ label }) => !exclude.includes(label) && label.includes(draft));
  return [
    ...open.filter(({ label }) => label.startsWith(draft)),
    ...open.filter(({ label }) => !label.startsWith(draft)),
  ].slice(0, limit);
}
