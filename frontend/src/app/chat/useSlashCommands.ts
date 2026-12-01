import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_SLASH_COMMANDS,
  toSlashCommand,
  type SlashCommand,
  type SlashCommandRecord,
} from "@/lib/slashCommands";

const ENDPOINT = "/api/preferences/slash-commands";
const QUERY_KEY = ["slash-commands"];

/** Fields the editor can write. */
export interface SlashCommandInput {
  trigger: string;
  title: string;
  description?: string;
  template: string;
  promptShort?: string | null;
  color: string;
  icon: string;
  args?: Array<{ name: string; placeholder: string; required: boolean }> | null;
  /** App action id; when set the command runs it and `template` may be empty. */
  actionId?: string | null;
}

async function fetchCommands(): Promise<SlashCommand[]> {
  const res = await fetch(ENDPOINT, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to load slash commands (${res.status})`);
  const data = (await res.json()) as { commands: SlashCommandRecord[] };
  return (data.commands ?? []).map(toSlashCommand);
}

async function writeJson(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((json as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return json;
}

/**
 * Load the slash commands (DB-backed, add-on-demand) plus CRUD mutations for
 * the inline editor. Falls back to DEFAULT_SLASH_COMMANDS if the fetch fails so
 * the menu still works offline (edits just won't persist in that state).
 */
export function useSlashCommands() {
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchCommands,
    staleTime: 5 * 60_000,
    // Keep the menu usable before the first fetch resolves / if it fails.
    placeholderData: DEFAULT_SLASH_COMMANDS,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: QUERY_KEY });

  const create = useMutation({
    mutationFn: (input: SlashCommandInput) => writeJson(ENDPOINT, "POST", input),
    onSuccess: invalidate,
  });
  const update = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<SlashCommandInput> }) =>
      writeJson(`${ENDPOINT}/${id}`, "PUT", input),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => writeJson(`${ENDPOINT}/${id}`, "DELETE"),
    onSuccess: invalidate,
  });

  const commands = useMemo(
    () => query.data ?? DEFAULT_SLASH_COMMANDS,
    [query.data],
  );

  return { commands, isLoading: query.isLoading, create, update, remove };
}
