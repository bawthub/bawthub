import type { CompanionMomentsResponse } from "@/lib/api-types";
import type { SavedSlashCommands } from "@/lib/slashCommandRecords";
import { fetchTurnLog } from "./turnLogs";
import type { requestData } from "./adminRequest";

// Only from the explicit Review action. Keep private context out of notices,
// persisted tool arguments, query caches and the authority to decide.
export async function adminTarget({ path, fields }: NonNullable<ReturnType<typeof requestData>>, signal: AbortSignal) {
  const read = async <T>(url: string): Promise<T> => {
    const response = await fetch(url, { signal, cache: "no-store" });
    if (!response.ok) throw new Error("Target unavailable");
    return response.json();
  };
  const parts = path.split("/").map(decodeURIComponent);
  if (path.startsWith("/v1/turn-logs/")) {
    const turn = await fetchTurnLog(parts[3]);
    if (!turn || turn.id !== parts[3]) return null;
    const text = !turn.trigger_hidden && turn.user_prompt?.replace(/\s+/g, " ").trim().slice(0, 100);
    return [turn.bot_id, turn.created_at, text].filter(Boolean).join(" · ");
  }
  if (path.startsWith("/v1/memory/companion/update/")) {
    const bot = fields.find(([key]) => key === "bot_id")?.[1];
    if (typeof bot !== "string") return null;
    const memory = await read<CompanionMomentsResponse>(`/api/chat/proxy/v1/memory/companion/moments?bot_id=${encodeURIComponent(bot)}`);
    const update = memory.bot_id === bot && memory.status.updates.find(row => row.id === parts[5]);
    return update ? `${bot} · ${update.day} · ${update.messages_read} messages read` : null;
  }
  if (path.startsWith("/api/preferences/slash-commands/")) {
    const { commands } = await read<SavedSlashCommands>("/api/preferences/slash-commands");
    const command = commands.find(row => row.id === parts[4]);
    return command ? `/${command.trigger.replace(/^\//, "")}` : null;
  }
  if (path.startsWith("/api/system/name-service/names/")) {
    const { list } = await read<{ list?: { names: { id: string; name: string; aliases: string[] }[] } }>("/api/system/name-service");
    const row = list?.names.find(item => item.id === parts[5]);
    return row ? [row.name, ...row.aliases].join("\n") : null;
  }
  if (path.startsWith("/api/avatar/presets/")) {
    const models = await read<{ path: string }[]>("/api/avatar/models");
    for (const model of models) {
      const rows = await read<{ id: string; name: string }[]>(`/api/avatar/presets?modelPath=${encodeURIComponent(model.path)}`);
      const outfit = rows.find(row => row.id === parts[4]);
      if (outfit) return outfit.name;
    }
    return null;
  }
  return "";
}
