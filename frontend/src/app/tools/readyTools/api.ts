import { requestJson } from "@/lib/apiClient";

/** Tools a bot has in every message, without looking them up (llm-bawt TASK-4143). */

export interface ReadyTool {
  name: string;
  title: string;
  /** Null for a connected server's tool: its text comes with the live list. */
  summary: string | null;
  /** "default", "tag:<slug>" and "bot": every list the tool is on. */
  sources: string[];
  on: boolean;
}

export type BotKind = "chat" | "claude";

export interface BotReadyTools {
  bot: string;
  kind: BotKind;
  supported: boolean;
  reason: string | null;
  /** A Claude bot on a local model gets no default or tag lists. */
  local_model: boolean;
  max: number;
  tools: ReadyTool[];
  /** On, but over the limit. */
  left_out: string[];
  changed: boolean;
}

export interface BotChange {
  add?: string[];
  remove?: string[];
  switch_off?: string[];
  switch_on?: string[];
}

export interface CatalogTool {
  name: string;
  title: string;
  summary: string;
  tokens: number;
  lookups: number;
}

export interface CatalogServer {
  id: string;
  name: string;
  status: "ok" | "unavailable";
  reason: string | null;
  warning: string | null;
  tools: CatalogTool[];
}

/** What a list can hold, asked of each server when read. */
export interface ToolCatalog {
  supported: boolean;
  reason: string | null;
  servers: CatalogServer[];
  /** Tools the bot's own settings switch off, with why. */
  off: Record<string, string>;
  lookup_days: number;
}

export interface SharedLists {
  max: number;
  defaults: Record<BotKind, { tools: string[]; changed: boolean }>;
  tags: Record<string, string[]>;
}

/** Whose list: one bot, every bot with a tag, or every bot of a kind. */
export type SharedTarget = { kind: "tag"; slug: string } | { kind: "default"; slug: BotKind };
export type ListTarget = { kind: "bot"; slug: string } | SharedTarget;

const V1 = "/api/chat/proxy/v1";
const bot = (slug: string) => `${V1}/bots/${encodeURIComponent(slug)}`;
const shared = (target: SharedTarget) =>
  `${V1}/ready-tools/${target.kind === "tag" ? "tags" : "defaults"}/${encodeURIComponent(target.slug)}`;
const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });

export const readyToolsApi = {
  bot: (slug: string) => requestJson<BotReadyTools>(`${bot(slug)}/ready-tools`),
  changeBot: (slug: string, change: BotChange) => requestJson<BotReadyTools>(`${bot(slug)}/ready-tools`, patch(change)),
  resetBot: (slug: string) => requestJson<BotReadyTools>(`${bot(slug)}/ready-tools`, { method: "DELETE" }),
  lists: () => requestJson<SharedLists>(`${V1}/ready-tools`),
  changeList: (target: SharedTarget, change: { add: string[]; remove: string[] }) =>
    requestJson<SharedLists>(shared(target), patch(change)),
  catalog: (target: ListTarget) =>
    requestJson<ToolCatalog>(`${target.kind === "bot" ? bot(target.slug) : shared(target)}/tools`),
};
