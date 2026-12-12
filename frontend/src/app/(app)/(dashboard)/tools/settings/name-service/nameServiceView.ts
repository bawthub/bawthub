/** Settings › Name service (TASK-3041): shapes and wording shared by the page and its tests. */

export const NAME_SERVICE_API = "/api/system/name-service";

export type NameStatus = "active" | "suspended" | "deleted";

export type IssuedName = {
  id: string;
  name: string;
  aliases: string[];
  status: NameStatus;
  created: number | null;
  seen: number | null;
  country: string | null;
  ip: string | null;
  reason: string | null;
  changed: number | null;
};

export type NamePolicy = { blocked: string[]; reserved: string[]; disclaimer: string };

export type NameServiceView =
  | { connected: false; url: string }
  | {
    connected: true;
    url: string;
    problem?: string;
    list?: { suffix: string; enrollment: "open" | "closed"; capacity: number; count: number; names: IssuedName[] };
    policy?: NamePolicy;
  };

const PROBLEMS: Record<string, string> = {
  rejected: "The name service didn't accept the admin token. Paste the current one.",
  unreachable: "Couldn't reach the name service. Check the address, or try again shortly.",
  bad_response: "The name service answered with something this page doesn't understand. It may need updating.",
  invalid: "Check the entries: words use letters, digits and hyphens only.",
  not_found: "That name isn't on the name service any more.",
  deleted: "That name was already deleted.",
  not_connected: "Connect the name service first.",
  reason_required: "Say why, in a few words.",
};

export function problemText(code: string | undefined | null): string {
  return (code && PROBLEMS[code]) || "Something went wrong. Try again.";
}

/** One word or name per line, or separated by commas. */
export function parseWords(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[\n,]+/)) {
    const word = part.trim().toLowerCase();
    if (word && !out.includes(word)) out.push(word);
  }
  return out;
}

export function invalidWords(words: string[]): string[] {
  return words.filter((word) => !/^[a-z0-9][a-z0-9-]{0,62}$/.test(word));
}

export const STATUS_LABEL: Record<NameStatus, string> = { active: "Active", suspended: "Suspended", deleted: "Deleted" };

/** Active first, then suspended, then deleted; newest first inside each. */
export function sortNames(names: IssuedName[]): IssuedName[] {
  const rank: Record<NameStatus, number> = { active: 0, suspended: 1, deleted: 2 };
  return [...names].sort((a, b) => rank[a.status] - rank[b.status] || (b.created ?? 0) - (a.created ?? 0));
}

export function filterNames(names: IssuedName[], query: string): IssuedName[] {
  const q = query.trim().toLowerCase();
  return q ? names.filter((n) => n.name.includes(q) || n.aliases.some((a) => a.includes(q))
    || n.ip?.includes(q) || n.country?.toLowerCase() === q) : names;
}

export function when(ms: number | null, now = Date.now()): string {
  if (ms === null) return "—";
  const minutes = Math.round((now - ms) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
