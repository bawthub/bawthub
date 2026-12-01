"use client";

/**
 * Mailbox actions shared by the Playground page, its viewer and the chat card
 * (TASK-2195). Every action refreshes all Playground queries (page lists,
 * Campus counts, chat cards). Delete moves to Trash with an Undo toast; only
 * "delete forever" removes content, and its caller confirms first.
 */
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { notify } from "@/app/notifications";
import { deleteForever, setArtifactState, type PlaygroundAction, type PlaygroundArtifact } from "./api";

/** Every Playground query key starts with one of these. */
export const PLAYGROUND_QUERY_ROOTS = [["playground"], ["playground-card"], ["playground-card-preview"]] as const;

const DONE: Partial<Record<PlaygroundAction, string>> = {
  archive: "Archived",
  unarchive: "Moved to Inbox",
  trash: "Moved to Trash",
  restore: "Restored",
};

/** The opposite action, offered as Undo. */
export const UNDO: Partial<Record<PlaygroundAction, PlaygroundAction>> = {
  archive: "unarchive",
  trash: "restore",
};

export function useMailbox() {
  const queryClient = useQueryClient();
  const refresh = useCallback(() => {
    for (const queryKey of PLAYGROUND_QUERY_ROOTS) void queryClient.invalidateQueries({ queryKey: [...queryKey] });
  }, [queryClient]);

  const act = useCallback(async (item: Pick<PlaygroundArtifact, "id" | "title">, action: PlaygroundAction) => {
    try {
      await setArtifactState(item.id, action);
    } catch {
      notify.error(`Couldn't update "${item.title}".`);
      return false;
    } finally {
      refresh();
    }
    const done = DONE[action];
    const undo = UNDO[action];
    if (done) {
      notify.info(`${done}: ${item.title}`, {
        dedupeKey: `playground-${item.id}`,
        action: undo ? {
          label: "Undo",
          onClick: () => {
            setArtifactState(item.id, undo)
              .catch(() => notify.error(`Couldn't undo for "${item.title}".`))
              .finally(refresh);
          },
        } : undefined,
      });
    }
    return true;
  }, [refresh]);

  const destroy = useCallback(async (item: Pick<PlaygroundArtifact, "id" | "title">) => {
    try {
      await deleteForever(item.id);
      notify.success(`Deleted forever: ${item.title}`);
      return true;
    } catch {
      notify.error(`Couldn't delete "${item.title}".`);
      return false;
    } finally {
      refresh();
    }
  }, [refresh]);

  return { act, destroy, refresh };
}
