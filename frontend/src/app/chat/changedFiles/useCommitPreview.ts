"use client";

/**
 * Commit-preview flow: clicking a Commit button no longer fire-and-forgets the
 * generated prompt. It renders the registry-owned template, opens a review
 * dialog with the exact message that will be sent, and only after the user
 * confirms does the prompt go out and the durable commit boundary advance.
 *
 * The promise returned by `requestCommit` settles when the whole flow ends:
 * resolve on send (or dismiss), reject on cancel/error — so the card's
 * "Requested" state only appears for scopes that were actually sent.
 */
import { useCallback, useRef, useState } from "react";
import { notify } from "@/lib/notifications/notify";
import { renderScopedCommitPrompt } from "./commitPrompt";
import type { ChangedFilesSummary, CommitChangedFiles } from "./types";

export interface CommitPreviewState {
  phase: "loading" | "ready" | "sending";
  summary: ChangedFilesSummary;
  prompt: string;
}

interface PendingCommit {
  summary: ChangedFilesSummary;
  sessionId: string | null;
  resolve: () => void;
  reject: (error: Error) => void;
}

export interface UseCommitPreviewArgs {
  /** Sends the reviewed prompt and advances the commit boundary. */
  execute: (
    summary: ChangedFilesSummary,
    sessionId: string | null,
    prompt: string,
  ) => Promise<void>;
  /** Advances the commit boundary without sending anything (scratch-only scopes). */
  acknowledge: (
    summary: ChangedFilesSummary,
    sessionId: string | null,
  ) => Promise<void>;
}

export function useCommitPreview({ execute, acknowledge }: UseCommitPreviewArgs) {
  const [state, setState] = useState<CommitPreviewState | null>(null);
  const pendingRef = useRef<PendingCommit | null>(null);

  const requestCommit: CommitChangedFiles = useCallback((
    summary,
    sessionId = null,
    options,
  ) => {
    if (options?.dismissOnly) {
      return acknowledge(summary, sessionId ?? null);
    }
    return new Promise<void>((resolve, reject) => {
      // A second request replaces any dangling one (shouldn't happen — the
      // dialog is modal — but never leave a promise unsettled).
      pendingRef.current?.reject(new Error("commit preview superseded"));
      pendingRef.current = { summary, sessionId: sessionId ?? null, resolve, reject };
      setState({ phase: "loading", summary, prompt: "" });
      renderScopedCommitPrompt(summary)
        .then((prompt) => {
          if (pendingRef.current?.summary !== summary) return;
          setState({ phase: "ready", summary, prompt });
        })
        .catch((error: unknown) => {
          if (pendingRef.current?.summary !== summary) return;
          notify.error("Couldn't render the commit message. Nothing was sent.", {
            dedupeKey: "commit-preview-render-error",
          });
          pendingRef.current = null;
          setState(null);
          reject(error instanceof Error ? error : new Error(String(error)));
        });
    });
  }, [acknowledge]);

  const confirm = useCallback(async (editedPrompt: string) => {
    const pending = pendingRef.current;
    if (!pending) return;
    setState((current) => (current
      ? { ...current, phase: "sending", prompt: editedPrompt }
      : current));
    try {
      await execute(pending.summary, pending.sessionId, editedPrompt);
      pendingRef.current = null;
      setState(null);
      pending.resolve();
    } catch {
      // Executor already notified; keep the dialog open so the user can retry.
      setState((current) => (current
        ? { ...current, phase: "ready", prompt: editedPrompt }
        : current));
    }
  }, [execute]);

  const cancel = useCallback(() => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setState(null);
    pending?.reject(new Error("commit preview cancelled"));
  }, []);

  return { state, requestCommit, confirm, cancel };
}
