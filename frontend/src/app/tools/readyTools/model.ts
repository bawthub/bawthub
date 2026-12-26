import type { BotChange, BotKind, BotReadyTools, CatalogServer, CatalogTool, ReadyTool, SharedLists, SharedTarget, ToolCatalog } from "./api";
import { isAgentBot, type BotRecord } from "@/lib/useBots";

export const KIND_LABEL: Record<BotKind, string> = { chat: "chat bots", claude: "Claude bots" };
const HOME_SERVER = "bawthub";

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const number = (n: number) => n.toLocaleString("en-US");

/** The one list a tool is shown under, though it may be on several: the default first, then a tag, then the bot. */
export function shownUnder(tool: ReadyTool): string {
  return tool.sources.includes("default") ? "default" : tool.sources.find((s) => s.startsWith("tag:")) ?? "bot";
}

const inherited = (tool: ReadyTool) => tool.sources.some((s) => s !== "bot");

/** A change as the server will answer it, so a tick or a switch shows at once. */
export function applyChange(bot: BotReadyTools, change: BotChange, titleOf: (name: string) => string = readable): BotReadyTools {
  const on = new Set([...change.add ?? [], ...change.switch_on ?? []]);
  const gone = new Set([...change.remove ?? [], ...change.switch_off ?? []]);
  const tools = bot.tools
    .filter((t) => !(gone.has(t.name) && !inherited(t)))
    .map((t) => on.has(t.name) ? { ...t, on: true } : gone.has(t.name) ? { ...t, on: false } : t);
  for (const name of on) {
    if (!tools.some((t) => t.name === name)) tools.push({ name, title: titleOf(name), summary: null, sources: ["bot"], on: true });
  }
  return { ...bot, tools, changed: tools.some((t) => !t.on || t.sources.includes("bot")) };
}

/** Ticking or unticking a tool for one bot: its own pick is added or removed, an inherited one switched. */
export function toggleChange(bot: BotReadyTools, name: string, on: boolean): BotChange {
  const listed = bot.tools.find((t) => t.name === name);
  if (listed && inherited(listed)) return on ? { switch_on: [name] } : { switch_off: [name] };
  return on ? { add: [name] } : { remove: [name] };
}

export function readable(name: string): string {
  const words = name.slice(name.indexOf("__") < 0 ? 0 : name.indexOf("__") + 2).replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface Listed {
  tool: CatalogTool;
  server: CatalogServer;
}

export function indexCatalog(catalog: ToolCatalog | undefined): Map<string, Listed> {
  return new Map((catalog?.servers ?? []).flatMap((server) => server.tools.map((tool) => [tool.name, { tool, server }] as const)));
}

export function tokensOf(names: Iterable<string>, index: Map<string, Listed>): number {
  let sum = 0;
  for (const name of names) sum += index.get(name)?.tool.tokens ?? 0;
  return sum;
}

/** The listed tools the bot really gets: not those its settings switch off or whose server is silent. */
export function usable(names: readonly string[], catalog: ToolCatalog | undefined, index: Map<string, Listed>): string[] {
  return catalog ? names.filter((name) => index.has(name) && !catalog.off[name]) : [...names];
}

/** The server a tool belongs to when that server didn't answer. */
export function silentServer(name: string, catalog: ToolCatalog | undefined): CatalogServer | null {
  const at = name.indexOf("__");
  const id = at < 0 ? HOME_SERVER : name.slice(0, at);
  return catalog?.servers.find((s) => s.id === id && s.status === "unavailable") ?? null;
}

export interface RowText {
  title: string;
  note: string;
  /** Amber: the bot can't use it as things stand. */
  problem: boolean;
}

/** A listed tool's name and second line. `who` is the bot's name, or "these bots". */
export function rowText(tool: Pick<ReadyTool, "name"> & Partial<ReadyTool>, who: string,
  catalog: ToolCatalog | undefined, index: Map<string, Listed>): RowText {
  const live = index.get(tool.name);
  const title = live?.tool.title ?? tool.title ?? readable(tool.name);
  const problem = (note: string): RowText => ({ title, note, problem: true });
  const silent = silentServer(tool.name, catalog);
  if (silent) return problem(`${silent.name} isn’t answering, so ${who} can’t use this now`);
  if (tool.on === false) return problem(`Off for ${who}`);
  if (catalog?.off[tool.name]) return problem(catalog.off[tool.name]);
  if (live) {
    const from = live.server.id === HOME_SERVER ? "" : live.server.name;
    return { title, note: [live.tool.summary, from].filter(Boolean).join(" · "), problem: false };
  }
  if (catalog?.supported) return problem(`${who.charAt(0).toUpperCase()}${who.slice(1)} can’t use this tool`);
  return { title, note: tool.summary ?? "", problem: false };
}

/** What changed between two lists, for a save that leaves other people's edits alone. */
export function listDiff(before: readonly string[], after: readonly string[]): { add: string[]; remove: string[] } {
  return { add: after.filter((n) => !before.includes(n)), remove: before.filter((n) => !after.includes(n)) };
}

export const flip = (list: readonly string[], name: string) =>
  list.includes(name) ? list.filter((n) => n !== name) : [...list, name];

export function matches(tool: CatalogTool, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || `${tool.name} ${tool.title} ${tool.summary}`.toLowerCase().includes(q);
}

/** The tools looked up most lately that aren't ready yet. */
export function mostLookedUp(catalog: ToolCatalog, has: (name: string) => boolean, limit = 6): string[] {
  return catalog.servers.flatMap((s) => s.tools)
    .filter((t) => t.lookups > 0 && !has(t.name))
    .sort((a, b) => b.lookups - a.lookups || a.title.localeCompare(b.title))
    .slice(0, limit).map((t) => t.name);
}

export const botKind = (bot: Pick<BotRecord, "agent_backend">): BotKind | null =>
  !isAgentBot(bot) ? "chat" : bot.agent_backend === "claude-code" ? "claude" : null;

/** The longest list one of these bots would have, before its own changes: its default plus its tags, with `draft` in place of one of them. */
export function longestList(target: SharedTarget, draft: readonly string[], lists: SharedLists, bots: readonly BotRecord[]): { bot: BotRecord | null; count: number } {
  let longest: { bot: BotRecord | null; count: number } = { bot: null, count: target.kind === "default" ? draft.length : 0 };
  for (const bot of bots) {
    const kind = botKind(bot);
    const tags = bot.tags ?? [];
    if (!kind || !(target.kind === "default" ? kind === target.slug : tags.includes(target.slug))) continue;
    const names = new Set(target.kind === "default" ? draft : lists.defaults[kind].tools);
    for (const tag of tags) for (const name of target.kind === "tag" && tag === target.slug ? draft : lists.tags[tag] ?? []) names.add(name);
    if (names.size > longest.count) longest = { bot, count: names.size };
  }
  return longest;
}

/** Tools every bot with this tag has from its default already; with no bots yet, what both defaults share. */
export function defaultForTag(tag: string, lists: SharedLists, bots: readonly BotRecord[]): string[] {
  const kinds = new Set(bots.filter((bot) => bot.tags?.includes(tag)).flatMap((bot) => botKind(bot) ?? []));
  const [first, ...rest] = [...kinds.size ? kinds : new Set<BotKind>(["chat", "claude"])].map((kind) => lists.defaults[kind].tools);
  return first.filter((name) => rest.every((list) => list.includes(name)));
}

/** A server's reason as a sentence of its own: capitalised, with a full stop. */
export const sentence = (text: string) => {
  const said = text.trim();
  return said && said[0].toUpperCase() + said.slice(1) + (/[.!?]$/.test(said) ? "" : ".");
};
