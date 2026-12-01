/** Bot-proposed ops catalog edits (TASK-2630) and their readable diff. */

export type ProposalItem = {
  id: string;
  operation_slug: string;
  base_version: number;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  status: string;
  result_version: number | null;
};

export type ProposalBatch = {
  batch_id: string;
  reason: string;
  proposed_by: string;
  created_at: string | null;
  status: string;
  items: ProposalItem[];
};

export type DiffLine = { kind: "removed" | "added"; text: string };
/** `full` holds the exact old and new values for the card's expander. */
export type FieldDiff = { field: string; lines: DiffLine[]; full: { before: string; after: string } };

/** Leaf values of parsed JSON as `path: value` lines, so every changed line
 * says where it is (e.g. `steps[1].service: "app"`), whatever the nesting. */
function flatten(value: unknown, path: string, out: string[]): void {
  if (Array.isArray(value) && value.length > 0) {
    value.forEach((v, i) => flatten(v, `${path}[${i}]`, out));
  } else if (value !== null && typeof value === "object" && Object.keys(value).length > 0) {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out);
  } else {
    out.push(`${path || "(value)"}: ${JSON.stringify(value)}`);
  }
}

function parsedJson(value: unknown): unknown {
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function lines(value: unknown): string[] {
  const parsed = parsedJson(value);
  if (parsed !== undefined) {
    const out: string[] = [];
    flatten(parsed, "", out);
    return out;
  }
  return typeof value === "string" ? value.split("\n") : [JSON.stringify(value) ?? "null"];
}

function pretty(value: unknown): string {
  const parsed = parsedJson(value);
  if (parsed !== undefined) return JSON.stringify(parsed, null, 2);
  return typeof value === "string" ? value : JSON.stringify(value) ?? "null";
}

/** Ordered line diff (LCS); unchanged lines are dropped, order changes show. */
function lineDiff(old: string[], next: string[]): DiffLine[] {
  const n = old.length, m = next.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = old[i] === next[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && old[i] === next[j]) { i++; j++; }
    else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) out.push({ kind: "removed", text: old[i++] });
    else out.push({ kind: "added", text: next[j++] });
  }
  return out;
}

/** The changed lines of each field, each naming its path. When the parsed
 * values are equal (only formatting differs) the exact raw values are shown. */
export function fieldDiffs(item: Pick<ProposalItem, "before" | "after">): FieldDiff[] {
  return Object.keys(item.after).sort().map((field) => {
    const before = item.before[field], after = item.after[field];
    const diff = lineDiff(lines(before), lines(after));
    const exact = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v) ?? "null");
    return {
      field,
      lines: diff.length > 0 ? diff : [{ kind: "removed", text: exact(before) }, { kind: "added", text: exact(after) }],
      full: { before: pretty(before), after: pretty(after) },
    };
  });
}

export const STATUS_TEXT: Record<string, string> = {
  pending: "Waiting for you",
  approved: "Applied",
  rejected: "Rejected",
  stale: "Out of date: an operation changed since it was proposed",
};
