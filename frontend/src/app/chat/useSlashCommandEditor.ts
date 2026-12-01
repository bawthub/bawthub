"use client";

import { useCallback, useState } from "react";
import type { SlashCommand } from "@/lib/slashCommands";
import type { useSlashCommands } from "./useSlashCommands";

type SlashMutations = Pick<ReturnType<typeof useSlashCommands>, "create" | "update" | "remove">;

/**
 * State for the composer's inline slash-command editor (extracted from
 * Composer.tsx). `editing` is null when closed, `{ cmd: null }` for a new
 * command, `{ cmd }` when editing one. Closing returns focus to the textarea
 * and lets the slash menu re-open.
 */
export function useSlashCommandEditor({
  create,
  update,
  remove,
  textareaRef,
  reopenMenu,
}: SlashMutations & {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  reopenMenu: () => void;
}) {
  const [editing, setEditing] = useState<{ cmd: SlashCommand | null } | null>(null);

  const close = useCallback(() => {
    setEditing(null);
    create.reset();
    update.reset();
    remove.reset();
    const el = textareaRef.current;
    requestAnimationFrame(() => {
      el?.focus();
      reopenMenu();
    });
  }, [create, update, remove, textareaRef, reopenMenu]);

  const save = useCallback(
    (input: Parameters<typeof create.mutate>[0]) => {
      if (!editing) return;
      if (editing.cmd) {
        update.mutate({ id: editing.cmd.id, input }, { onSuccess: () => close() });
      } else {
        create.mutate(input, { onSuccess: () => close() });
      }
    },
    [editing, update, create, close],
  );

  const deleteCmd = useCallback(() => {
    if (!editing?.cmd) return;
    remove.mutate(editing.cmd.id, { onSuccess: () => close() });
  }, [editing, remove, close]);

  return {
    editing,
    setEditing,
    close,
    save,
    deleteCmd,
    busy: create.isPending || update.isPending || remove.isPending,
    error: (create.error || update.error || remove.error)?.message ?? null,
  };
}
