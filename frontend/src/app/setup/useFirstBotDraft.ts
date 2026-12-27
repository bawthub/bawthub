import { useEffect, useMemo, useState } from "react";
import { useBots } from "@/lib/useBots";
import { type FirstBotDraft } from "./FirstBotPanel";
import { withFollowedId } from "./followedDraftId";
import { DRAFT_STORAGE_KEY, PENDING_BOT_STORAGE_KEY, readStoredDraft } from "./wizardStorage";

/** The custom bot being filled in, kept across reloads. */
export function useFirstBotDraft() {
  const [stored, setDraft] = useState<FirstBotDraft>(readStoredDraft);
  const { bots, isLoading } = useBots({ includeInactive: true });
  const draft = useMemo(() => withFollowedId(stored, bots, window.localStorage.getItem(PENDING_BOT_STORAGE_KEY)), [stored, bots]);

  useEffect(() => {
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(stored));
  }, [stored]);

  // Until the bots are known, an ID that follows the name may still change.
  return { draft, setDraft, idPending: isLoading && !stored.slugTouched };
}
