"use client";

/**
 * `/msg` / `/m` composer state: recipient picking, keyboard handling and the
 * send. The draft is the only source of truth (see parseDirectMessage.ts);
 * this hook holds just the picker highlight, the dismissed flag and the
 * in-flight/error status.
 *
 * Precedence: while the draft is a direct message, this hook owns Enter, Tab,
 * arrows and Escape, and the Composer suppresses the custom slash menu and the
 * ordinary send. A direct-message draft is never sent to the pane's own bot.
 */
import { useCallback, useId, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { useBots, isAgentBot, type BotRecord } from "@/lib/useBots";
import { usePreference } from "@/lib/preferences";
import { asBotSlug } from "@/lib/botSlug";
import { notify } from "@/app/notifications";
import { useNavigateToBot } from "../../useNavigateToBot";
import { useChatStreamActions } from "../stream/chatStreamActions";
import { useViewerAuthor } from "../useViewerAuthor";
import { STREAMING_VOICE_PREF_KEY } from "../voice/voicePrefs";
import { addressDraft, filterRecipients, messageableRecipients, parseDirectMessage } from "./parseDirectMessage";
import { sendDirectMessage, type SendDirectMessageResult } from "./sendDirectMessage";

export interface UseDirectMessageArgs {
  draft: string;
  setDraft: (value: string) => void;
  /** The pane's own bot: excluded from recipients. */
  selectedBot: string;
  selectedUser: string | null;
  hasAttachments: boolean;
  injectUserPrefix: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

export function useDirectMessage({
  draft,
  setDraft,
  selectedBot,
  selectedUser,
  hasAttachments,
  injectUserPrefix,
  textareaRef,
}: UseDirectMessageArgs) {
  const { bots } = useBots();
  const recipients = useMemo(() => messageableRecipients(bots, selectedBot), [bots, selectedBot]);
  const parsed = useMemo(() => parseDirectMessage(draft, recipients), [draft, recipients]);
  const matches = useMemo(
    () => (parsed.kind === "picking" ? filterRecipients(recipients, parsed.query) : []),
    [parsed, recipients],
  );
  const recipient: BotRecord | null = parsed.kind === "addressed"
    ? recipients.find((b) => b.slug === parsed.recipient) ?? null
    : null;

  const [activeIdxRaw, setActiveIdx] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const activeIdx = Math.min(activeIdxRaw, Math.max(matches.length - 1, 0));
  const menuVisible = parsed.kind === "picking" && !menuClosed;

  const streamActions = useChatStreamActions();
  const viewerAuthor = useViewerAuthor(selectedUser);
  const [ttsByBot] = usePreference<Record<string, boolean>>(STREAMING_VOICE_PREF_KEY, {});
  const navigateToBot = useNavigateToBot();

  /** Draft edits re-open the picker and drop a stale error. */
  const onDraftEdited = useCallback(() => {
    setActiveIdx(0);
    setMenuClosed(false);
    setError(null);
  }, []);

  const choose = useCallback(
    (bot: BotRecord) => {
      if (parsed.kind !== "picking") return;
      setDraft(addressDraft(parsed.trigger, bot.slug));
      setError(null);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    },
    [parsed, setDraft, textareaRef],
  );

  /** Drop the recipient; the typed body stays as an ordinary draft. */
  const clearRecipient = useCallback(() => {
    setDraft(parsed.kind === "addressed" ? parsed.body : "");
    setError(null);
    textareaRef.current?.focus();
  }, [parsed, setDraft, textareaRef]);

  const send = useCallback(async (): Promise<SendDirectMessageResult | null> => {
    if (parsed.kind === "none" || sending) return null;
    if (parsed.kind === "picking") {
      const message = matches.length
        ? "Pick a bot from the list first."
        : parsed.query ? `No bot matches “${parsed.query}”.` : "No other bots available.";
      setError(message);
      return { ok: false, reason: "unknown-recipient", message };
    }
    setSending(true);
    setError(null);
    const result = await sendDirectMessage({
      recipient: recipient ? { ...recipient, isAgent: isAgentBot(recipient) } : null,
      body: parsed.body,
      userId: selectedUser,
      hasAttachments,
      viewerAuthor,
      injectUserPrefix,
      ttsMode: recipient ? ttsByBot[recipient.slug] ?? false : false,
      chatStream: streamActions,
    });
    setSending(false);
    if (result.ok) {
      setDraft("");
      // Recipient validated against the roster this send resolved from.
      const slug = asBotSlug(result.recipient.slug, recipients);
      notify.success(`Sent to ${result.recipient.name}`, {
        source: "Chat",
        dedupeKey: `direct-message:${result.recipient.slug}`,
        ...(slug ? { action: { label: "Open chat", onClick: () => navigateToBot(slug, { surface: "chat" }) } } : {}),
      });
    } else {
      setError(result.message);
      if (result.reason === "failed") notify.error(result.message, { source: "Chat" });
    }
    return result;
  }, [parsed, sending, matches.length, recipient, selectedUser, hasAttachments, viewerAuthor,
    injectUserPrefix, ttsByBot, streamActions, setDraft, navigateToBot, recipients]);

  /** Returns true when the key was a direct-message key and is handled. */
  const handleKeyDown = useCallback(
    (e: KeyboardEvent): boolean => {
      if (parsed.kind === "none") return false;
      const enter = e.key === "Enter" && !e.shiftKey;
      if (parsed.kind === "picking" && menuVisible) {
        const n = matches.length;
        if (n && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          setActiveIdx((i) => (e.key === "ArrowDown" ? (i + 1) % n : (i - 1 + n) % n));
          return true;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setMenuClosed(true);
          return true;
        }
        if ((enter || e.key === "Tab") && n) {
          e.preventDefault();
          choose(matches[activeIdx]);
          return true;
        }
      }
      if (enter) {
        // Never falls through to the ordinary send for this pane's bot.
        e.preventDefault();
        void send();
        return true;
      }
      return false;
    },
    [parsed.kind, menuVisible, matches, activeIdx, choose, send],
  );

  return {
    /** True whenever the draft is `/msg` or `/m` (picking or addressed). */
    active: parsed.kind !== "none",
    parsed,
    recipient,
    matches,
    activeIdx,
    setActiveIdx,
    menuVisible,
    closeMenu: useCallback(() => setMenuClosed(true), []),
    reopenMenu: useCallback(() => setMenuClosed(false), []),
    listId,
    activeOptionSlug: menuVisible ? matches[activeIdx]?.slug ?? null : null,
    sending,
    error,
    onDraftEdited,
    choose,
    clearRecipient,
    send,
    handleKeyDown,
  };
}

export type DirectMessageState = ReturnType<typeof useDirectMessage>;
