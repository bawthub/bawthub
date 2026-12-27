import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/apiClient";
import { type BotProfileDetail, type BotCreateRequest } from "@/app/tools/api";
import { BOTS_QUERY_KEY, type BotRecord } from "@/lib/useBots";
import { blankBotDraft } from "./createDraft";
import { notify } from "@/lib/notifications/notify";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { clearSubmittedBotDraft, loadBotDraft, sameBotDraft, saveBotDraft } from "./draftStorage";
import { createFailureMessage, submitBotDraft, withCreatedBot } from "./createResult";
import { useBotTagCatalog } from "@/app/tools/useBotTagCatalog";
import type { BotEditorForm } from "./types";
import { emitAppEvent } from "@/lib/appEvents";
import { unsafeBotSlug } from "@/lib/botSlug";
import { useNavigateToBot } from "@/app/useNavigateToBot";

interface NewBotDraftInput {
  selectedUser: string;
  /** The bot exists: open it in the editor. */
  onCreated: (created: BotProfileDetail, runtimeSettings: Record<string, unknown>) => void;
}

/** The New Bot form: its draft, kept per user for this browser session, and creating the bot. */
export function useNewBotDraft({ selectedUser, onCreated }: NewBotDraftInput) {
  const queryClient = useQueryClient();
  const { invalidate: invalidateTagCatalog } = useBotTagCatalog();
  const navigateToBot = useNavigateToBot();
  const [newBotOpen, setNewBotOpen] = useState(false);
  // Only an ID the user typed; null follows the name.
  const [newBotSlug, setNewBotSlug] = useState<string | null>(null);
  // Keep the new-bot draft separate from the selected bot and across close/reopen.
  const [newBotDraft, setNewBotDraft] = useState<BotEditorForm | null>(blankBotDraft);
  const [draftOwner, setDraftOwner] = useState("");
  const [draftReady, setDraftReady] = useState(false);
  // Start over mounts a fresh form, so nothing it had open or running survives.
  const [version, setVersion] = useState(0);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const createInFlight = useRef(false);
  const latestDraftRef = useRef({ slug: newBotSlug, form: newBotDraft });
  useEffect(() => { latestDraftRef.current = { slug: newBotSlug, form: newBotDraft }; }, [newBotSlug, newBotDraft]);
  const createOwnerRef = useRef({ user: selectedUser || "" });
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    createOwnerRef.current = { user: selectedUser || "" };
  }, [selectedUser]);

  // A draft survives route navigation and close/reopen in this browser session.
  // The owner key prevents one selected user's draft appearing under another.
  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    const owner = selectedUser || "";
    const saved = loadBotDraft(window.sessionStorage, owner);
    queueMicrotask(() => {
      if (cancelled) return;
      setNewBotSlug(saved.slug);
      setNewBotDraft(saved.form);
      setCreateError(null);
      setDraftOwner(owner);
      setDraftReady(true);
    });
    return () => { cancelled = true; };
  }, [selectedUser]);
  useEffect(() => {
    if (!draftReady || draftOwner !== (selectedUser || "") || !newBotDraft || typeof window === "undefined") return;
    saveBotDraft(window.sessionStorage, draftOwner, { slug: newBotSlug, form: newBotDraft });
  }, [draftReady, draftOwner, selectedUser, newBotSlug, newBotDraft]);
  // Another user's draft is never shown, saved or submitted.
  const ready = draftReady && draftOwner === (selectedUser || "");

  const onCreate = async (payload: BotCreateRequest) => {
    if (createInFlight.current || !ready || !newBotDraft) return;
    const owner = createOwnerRef.current;
    const submittedDraft = newBotDraft;
    const submittedSlug = newBotSlug;
    createInFlight.current = true;
    setCreating(true);
    setCreateError(null);
    let created: BotProfileDetail;
    try {
      created = await submitBotDraft(payload);
    } catch (err) {
      if (mountedRef.current && createOwnerRef.current === owner) {
        const message = createFailureMessage(err);
        // Field validation stays with the draft. So does a server or network
        // failure: its global notice can't say the bot may have been saved.
        if (serverErrorAlreadyShown(err) || (err instanceof ApiError && [400, 409, 422].includes(err.status))) setCreateError(message);
        else notify.error(message);
      }
      return;
    } finally {
      createInFlight.current = false;
      if (mountedRef.current) setCreating(false);
    }
    // The POST is committed. Refresh/selection failures must never be reported
    // as a failed create, retried automatically, or compensated with a delete.
    queryClient.setQueryData<BotRecord[]>(BOTS_QUERY_KEY, (bots) => withCreatedBot(bots, created));
    emitAppEvent("app:bots-updated");
    void invalidateTagCatalog();
    try {
      clearSubmittedBotDraft(window.sessionStorage, owner.user, { slug: submittedSlug, form: submittedDraft });
    } catch { /* Browser storage access can be denied; the POST is still committed. */ }
    if (!mountedRef.current || createOwnerRef.current.user !== owner.user) return;
    onCreated(created, payload.runtime_settings ?? {});
    // An already-running model/runtime lookup may finish despite the disabled
    // fieldset. Never discard a newer draft that arrived while POST was pending.
    if (latestDraftRef.current.form && sameBotDraft(
      { slug: latestDraftRef.current.slug, form: latestDraftRef.current.form },
      { slug: submittedSlug, form: submittedDraft },
    )) {
      setNewBotSlug(null);
      setNewBotDraft(blankBotDraft());
      setNewBotOpen(false);
    }
    notify.success(`${created.name} is ready`, {
      action: { label: "Start chatting", onClick: () => navigateToBot(unsafeBotSlug(created.slug), { surface: "chat" }) },
    });
  };

  const startOver = () => {
    setNewBotSlug(null);
    setNewBotDraft(blankBotDraft());
    setCreateError(null);
    setVersion((current) => current + 1);
  };

  return {
    newBotOpen, setNewBotOpen, newBotSlug, setNewBotSlug, newBotDraft, setNewBotDraft,
    ready, version, creating, createError, isCreating: () => createInFlight.current, onCreate, startOver,
  };
}
