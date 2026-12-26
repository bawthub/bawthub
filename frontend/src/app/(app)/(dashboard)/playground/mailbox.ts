"use client";

/**
 * Mailbox actions shared by the Playground page, its viewer and the chat card
 * (TASK-2195). Every action refreshes all Playground queries (page lists,
 * Campus counts, chat cards). Delete moves to Trash with an Undo toast; only
 * "delete forever" removes content, and its caller confirms first.
 */
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { notify } from "@/lib/notifications/notify";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { batchState, deleteForever, setArtifactState, type PlaygroundAction, type PlaygroundArtifact, type PlaygroundView } from "./api";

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

/** Say what failed, unless the app-wide server error notice already did. */
function reportFailed(err: unknown, message: string) {
  if (!serverErrorAlreadyShown(err)) notify.error(message);
}

export function useMailbox() {
  const queryClient = useQueryClient();
  const refresh = useCallback(() => {
    for (const queryKey of PLAYGROUND_QUERY_ROOTS) void queryClient.invalidateQueries({ queryKey: [...queryKey] });
  }, [queryClient]);

  const act = useCallback(async (item: Pick<PlaygroundArtifact, "id" | "title">, action: PlaygroundAction) => {
    try {
      await setArtifactState(item.id, action);
    } catch (err) {
      reportFailed(err, `Couldn't update "${item.title}".`);
      return false;
    } finally {
      refresh();
    }
    const done = DONE[action];
    const undo = UNDO[action];
    if (done) {
      notify.info(`${done}: ${item.title}`, {
        dedupeKey: `playground-${item.id}`,
        // Restoring what was just deleted must not keep that notice's Undo.
        replace: true,
        action: undo ? {
          label: "Undo",
          onClick: () => {
            setArtifactState(item.id, undo)
              .catch((err: unknown) => reportFailed(err, `Couldn't undo for "${item.title}".`))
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
    } catch (err) {
      reportFailed(err, `Couldn't delete "${item.title}".`);
      return false;
    } finally {
      refresh();
    }
  }, [refresh]);

  const batch = async (view: PlaygroundView, ids: string[], action: PlaygroundAction | "delete") => {
    try {
      await batchState(view, ids, action);
      const done = { ...DONE, read: "Marked read", unread: "Marked unread", delete: "Deleted forever" }[action];
      const undo = action !== "delete" && UNDO[action];
      notify.info(`${done}: ${ids.length} ${ids.length === 1 ? "item" : "items"}`, {
        action: undo ? {
          label: "Undo",
          onClick: () => {
            batchState(action === "archive" ? "archive" : "trash", ids, undo)
              .catch((err: unknown) => reportFailed(err, "Couldn't undo. Check the list and try again."))
              .finally(refresh);
          },
        } : undefined,
      });
    } catch (err) {
      reportFailed(err, "Couldn't update the selection. Check the list and try again.");
    } finally {
      refresh();
    }
  };

  return { act, destroy, refresh, batch };
}
