"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { setChangedFilesIgnored } from "./api";
import { decisionTargets } from "./decisions";
import type { ChangedFileEntry, ConversationChangedFilesSummary } from "./types";

export function useChangedFileDecisions(aggregate: ConversationChangedFilesSummary | null, sessionId: string | null) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = !!(aggregate?.bot_id && aggregate.user_id && sessionId);
  const change = async (files: ChangedFileEntry[], ignored: boolean) => {
    if (!available || busy || !files.length) return;
    setBusy(true);
    setError(null);
    try {
      await setChangedFilesIgnored({
        botId: aggregate!.bot_id!, userId: aggregate!.user_id!, sessionId: sessionId!,
        files: decisionTargets(files, aggregate?.history_files ?? [], ignored), ignored,
      });
      await queryClient.invalidateQueries({ queryKey: ["conversation-changed-files", aggregate!.bot_id!, aggregate!.user_id!] });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't update ignored changes");
    } finally {
      setBusy(false);
    }
  };
  return { available, busy, error, change };
}
