import { requestJson } from "@/lib/apiClient";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  BUILT_IN_SLASH_COMMANDS,
  bindCommand,
  mergeSlashCommands,
  type SlashCommand,
} from "@/lib/slashCommands";
import type { SavedSlashCommands } from "@/lib/slashCommandRecords";
import { useChatUiStore } from "./useChatUiStore";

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
  return mergeSlashCommands(await requestJson<SavedSlashCommands>(ENDPOINT, undefined, "Failed to load slash commands"));
}

const writeJson = (url: string, method: string, body?: unknown) =>
  requestJson<unknown>(url, { method, body: body ? JSON.stringify(body) : undefined });

const commandUrl = (id: string) => `${ENDPOINT}/${encodeURIComponent(id)}`;

/**
 * The slash commands (saved ones, then built-ins) plus CRUD mutations for the
 * inline editor. The built-ins stand in until the saved ones load, or if they can't.
 */
export function useSlashCommands() {
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchCommands,
    staleTime: 5 * 60_000,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: QUERY_KEY });

  const create = useMutation({
    mutationFn: (input: SlashCommandInput) => writeJson(ENDPOINT, "POST", input),
    onSuccess: invalidate,
  });
  const update = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<SlashCommandInput> }) =>
      writeJson(commandUrl(id), "PUT", input),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => writeJson(commandUrl(id), "DELETE"),
    onSuccess: invalidate,
  });

  return { commands: query.data ?? BUILT_IN_SLASH_COMMANDS, isLoaded: !!query.data, create, update, remove };
}

/** The commands as one chat's draft sees them (see `DraftBinding`), plus the CRUD of `useSlashCommands`. */
export function useDraftSlashCommands(draftKey: string) {
  const { commands, ...rest } = useSlashCommands();
  const binding = useChatUiStore((s) => s.byBot[draftKey]?.binding);
  return { ...rest, commands: useMemo(() => bindCommand(commands, binding), [commands, binding]) };
}
