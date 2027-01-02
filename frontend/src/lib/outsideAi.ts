/**
 * TASK-4766: which outside companies' AI this server may send people's words to.
 * llm-bawt makes the list. The iPhone app names them and asks before anything is
 * sent. Every change reaches open windows as `outside_ai_changed`, with the list.
 */
export interface OutsideAiCompany {
  id: string;
  name: string;
  /** Names of the bots that use it. */
  bots: string[];
  /** What else the server uses it for, such as "chat summaries". */
  uses: string[];
}

export const OUTSIDE_AI_API = "/api/outside-ai";

/** The list, or null when `raw` isn't one. */
export function parseOutsideAi(raw: unknown): OutsideAiCompany[] | null {
  const rows = (raw as { companies?: unknown } | null | undefined)?.companies;
  if (!Array.isArray(rows)) return null;
  const words = (value: unknown) => (Array.isArray(value) ? value.filter((word): word is string => typeof word === "string") : []);
  const list = rows.map((row) => ({ id: row?.id, name: row?.name, bots: words(row?.bots), uses: words(row?.uses) }));
  // A company that can't be named can't be agreed to, so the whole list is no good.
  return list.every((row) => typeof row.id === "string" && row.id && typeof row.name === "string" && row.name)
    ? list as OutsideAiCompany[] : null;
}
