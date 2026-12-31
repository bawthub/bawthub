"use client";

/**
 * `/msg` / `/m` composer state: recipient picking, keyboard handling and the
 * send. The draft is the only source of truth (see parseDirectMessage.ts);
 * this hook holds just the picker highlight, the dismissed flag and the
 * in-flight/error status.
 *
 * Precedence: while the draft is a direct message, this hook owns Enter, Tab,
 * and arrows, and the Composer suppresses the custom slash menu and the
 * ordinary send. A direct-message draft is never sent to the pane's own bot.
 */
import { useCallback, useId, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { useBots, isAgentBot, type BotRecord } from "@/lib/useBots";
import { usePreference } from "@/lib/preferences";
import { asBotSlug } from "@/lib/botSlug";
import { notify } from "@/lib/notifications/notify";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useNavigateToBot } from "../../useNavigateToBot";
import { useChatStreamActions } from "../stream/chatStreamActions";
import { useViewerAuthor } from "../useViewerAuthor";
import { STREAMING_VOICE_PREF_KEY } from "../voice/voicePrefs";
import {
  ALL_RECIPIENT,
  addRecipientDraft,
  allowsAll,
  filterRecipients,
  messageableRecipients,
  parseDirectMessage,
  pickerOptions,
} from "./parseDirectMessage";
import { sendDirectMessage, sendToAll, type SendDirectMessageResult } from "./sendDirectMessage";
import { sendsInlineAttachments } from "../stream/privateAttachments";
import type { ImageAttachment } from "../useImageAttachments";

import { runAppAction } from "@/app/appActions/appActionStore";
import { commandNames } from "@/lib/slashCommands";
import { useDraftSlashCommands } from "../useSlashCommands";
import { useChatUiStore } from "../useChatUiStore";
import { recipientPaneOpen } from "./recipientPane";
import { useDirectReplies } from "./directReplies";

/** A picker row: the "all" option or one bot. */
export type RecipientOption = typeof ALL_RECIPIENT | BotRecord;

/** Stable row key (and option id suffix) for a picker row. */
export function optionKey(option: RecipientOption | undefined): string | null {
  if (!option) return null;
  return option === ALL_RECIPIENT ? ALL_RECIPIENT : option.slug;
}

export interface UseDirectMessageArgs {
  draft: string;
  /** Where the draft is kept. */
  draftKey: string;
  setDraft: (value: string) => void;
  /** The pane's own bot: excluded from recipients. */
  selectedBot: string;
  selectedUser: string | null;
  /** Images/files staged in this composer; sent with the `/msg` (TASK-3408). */
  attachments: readonly ImageAttachment[];
  /** Clears the staged attachments; called only on confirmed delivery. */
  clearAttachments: () => void;
  injectUserPrefix: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

export function useDirectMessage({
  draft,
  draftKey,
  setDraft,
  selectedBot,
  selectedUser,
  attachments,
  clearAttachments,
  injectUserPrefix,
  textareaRef,
}: UseDirectMessageArgs) {
  const { bots } = useBots();
  const recipients = useMemo(() => messageableRecipients(bots, selectedBot), [bots, selectedBot]);
  /** `/msg all` reaches every agent bot `/msg` may address (never the pane's own or a protected bot). */
  const allRecipients = useMemo(() => recipients.filter(isAgentBot), [recipients]);
  const allowAll = allowsAll(recipients, allRecipients.length);
  const { commands } = useDraftSlashCommands(draftKey);
  const names = useMemo(() => commandNames(commands, "direct-message"), [commands]);
  /** A message already in the box when `/msg` was typed over it: never read for recipients. */
  const under = useChatUiStore((s) => s.byBot[draftKey]?.under ?? null);
  const parsed = useMemo(() => parseDirectMessage(draft, names, recipients, allowAll, under), [draft, names, recipients, allowAll, under]);
  /** Bots already listed before the name being typed (`/msg snark,ro`). */
  const chosen = useMemo(() => (parsed.kind === "picking" ? parsed.chosen ?? [] : []), [parsed]);
  const matches = useMemo(
    () => (parsed.kind === "picking"
      ? filterRecipients(recipients.filter((b) => !chosen.includes(b.slug)), parsed.query)
      : []),
    [parsed, recipients, chosen],
  );
  /** Picker rows: "all" leads on an empty query, trails a bot name being typed; never inside a list. */
  const options: RecipientOption[] = useMemo(
    () => (parsed.kind === "picking" ? pickerOptions(matches, parsed.query, allowAll && !chosen.length) : []),
    [parsed, matches, allowAll, chosen],
  );
  const toAll = parsed.kind === "addressed" && allowAll && parsed.recipient === ALL_RECIPIENT;
  /** `/msg snark,rook`: the several bots a comma list names, in order. */
  const toMany: BotRecord[] = useMemo(() => {
    if (parsed.kind !== "addressed" || !parsed.recipients) return [];
    return parsed.recipients.map((s) => recipients.find((b) => b.slug === s)).filter((b): b is BotRecord => !!b);
  }, [parsed, recipients]);
  const recipient: BotRecord | null = parsed.kind === "addressed" && !toAll && !toMany.length
    ? recipients.find((b) => b.slug === parsed.recipient) ?? null
    : null;
  /** One send to several bots: `/msg all` or a comma list. */
  const group = toAll ? allRecipients : toMany;

  const [activeIdxRaw, setActiveIdx] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const activeIdx = Math.min(activeIdxRaw, Math.max(options.length - 1, 0));
  const menuVisible = parsed.kind === "picking" && !menuClosed;
  useOverlayEscape(menuVisible, () => setMenuClosed(true), { within: textareaRef });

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

  /** Pick a row. With `more`, keep the list open for another bot (`/msg snark,`). */
  const choose = useCallback(
    (option: RecipientOption, more = false) => {
      if (parsed.kind !== "picking") return;
      const { rest = "" } = parsed;
      // TASK-3565: "all" opens the Message bots dialog so recipients are picked there.
      // A message that was here first also stays here: closing the dialog drops its text.
      if (option === ALL_RECIPIENT) {
        setDraft(under ?? "");
        setError(null);
        runAppAction("message-bots", { text: rest });
        return;
      }
      const head = addRecipientDraft(parsed.trigger, parsed.chosen ?? [], option.slug, more);
      // The next name goes above the message already written.
      const text = rest && more ? `${head}\n${rest}` : head + rest;
      setDraft(text);
      setActiveIdx(0);
      setMenuClosed(false);
      setError(null);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        const caret = more ? head.length : text.length;
        el.setSelectionRange(caret, caret);
      });
    },
    [parsed, under, setDraft, textareaRef],
  );

  /** Drop the recipient; the typed body stays as an ordinary draft. */
  const clearRecipient = useCallback(() => {
    setDraft(parsed.kind === "addressed" ? parsed.body : parsed.kind === "picking" ? parsed.rest ?? "" : "");
    setError(null);
    textareaRef.current?.focus();
  }, [parsed, setDraft, textareaRef]);

  const send = useCallback(async (): Promise<SendDirectMessageResult | null> => {
    if (parsed.kind === "none" || sending) return null;
    if (parsed.kind === "picking") {
      const message = options.length
        ? "Pick a bot from the list first."
        : parsed.query ? `No bot matches “${parsed.query}”.` : "No other bots available.";
      setError(message);
      return { ok: false, reason: "unknown-recipient", message };
    }
    // TASK-3565: `/msg all <text>` opens the Message bots dialog with the text
    // prefilled; the recipients are picked there, nothing is sent from here.
    if (toAll) {
      setDraft(under ?? "");
      setError(null);
      runAppAction("message-bots", { text: parsed.body });
      return null;
    }
    setSending(true);
    setError(null);
    const sendTo = (bot: BotRecord) => sendDirectMessage({
      recipient: { ...bot, isAgent: isAgentBot(bot), isPrivate: sendsInlineAttachments(bot) },
      body: parsed.body,
      userId: selectedUser,
      attachments,
      viewerAuthor,
      injectUserPrefix,
      // A group send never starts spoken replies from several bots at once.
      ttsMode: group.length ? false : ttsByBot[bot.slug] ?? false,
      chatStream: streamActions,
    });
    /** One pill per bot that received it, exactly as a single `/msg` shows. */
    const announce = (sent: Extract<SendDirectMessageResult, { ok: true }>) => {
      // TASK-3548: its reply pops up here unless that chat is on screen by then.
      useDirectReplies.getState().track({ messageId: sent.messageId, botSlug: sent.recipient.slug, prompt: parsed.body });
      if (recipientPaneOpen(sent.recipient.slug)) return;
      // Recipient validated against the roster this send resolved from.
      const slug = asBotSlug(sent.recipient.slug, recipients);
      notify.success(`Sent to ${sent.recipient.name}`, {
        source: "Chat",
        dedupeKey: `direct-message:${sent.recipient.slug}`,
        ...(slug ? { action: { label: "Open chat", onClick: () => navigateToBot(slug, { surface: "chat" }) } } : {}),
      });
    };
    if (group.length) {
      const outcome = await sendToAll(group, sendTo, { body: parsed.body, userId: selectedUser, hasAttachments: attachments.length > 0 });
      setSending(false);
      outcome.sent.forEach(announce);
      // Any delivery clears the draft, so a retry can't double-send to bots that got it.
      if (outcome.sent.length) { setDraft(""); clearAttachments(); }
      if (outcome.error) {
        setError(outcome.error.message);
        if (outcome.sent.length || outcome.error.reason === "failed") notify.error(outcome.error.message, { source: "Chat" });
      }
      return outcome.error ?? outcome.sent[0] ?? null;
    }
    const result: SendDirectMessageResult = recipient
      ? await sendTo(recipient)
      : { ok: false, reason: "unknown-recipient", message: "Pick a bot from the list first." };
    setSending(false);
    if (result.ok) {
      setDraft("");
      clearAttachments();
      announce(result);
    } else {
      setError(result.message);
      if (result.reason === "failed") notify.error(result.message, { source: "Chat" });
    }
    return result;
  }, [parsed, under, sending, toAll, options.length, recipient, group, selectedUser, attachments, clearAttachments, viewerAuthor,
    injectUserPrefix, ttsByBot, streamActions, setDraft, navigateToBot, recipients]);

  /** Returns true when the key was a direct-message key and is handled. */
  const handleKeyDown = useCallback(
    (e: KeyboardEvent): boolean => {
      if (parsed.kind === "none") return false;
      const enter = e.key === "Enter" && !e.shiftKey;
      // `/msg snark,` + Space: the list is done, start the message.
      if (e.key === " " && parsed.kind === "picking" && parsed.chosen?.length && !parsed.query) {
        e.preventDefault();
        setDraft(`/${parsed.trigger} ${parsed.chosen.join(",")} ${parsed.rest ?? ""}`);
        return true;
      }
      if (parsed.kind === "picking" && menuVisible) {
        const n = options.length;
        if (n && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          setActiveIdx((i) => (e.key === "ArrowDown" ? (i + 1) % n : (i - 1 + n) % n));
          return true;
        }
        if ((enter || e.key === "Tab") && n) {
          e.preventDefault();
          choose(options[activeIdx]);
          return true;
        }
        // "," completes the bot being typed and starts the next name.
        const option = options[activeIdx];
        if (e.key === "," && parsed.query && option && option !== ALL_RECIPIENT) {
          e.preventDefault();
          choose(option, true);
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
    [parsed, menuVisible, options, activeIdx, choose, send, setDraft],
  );

  return {
    /** True whenever the draft is `/msg` or `/m` (picking or addressed). */
    active: parsed.kind !== "none",
    parsed,
    recipient,
    /** `/msg all`: the draft is addressed to every bot in `allRecipients`. */
    toAll,
    allRecipients,
    /** `/msg snark,rook`: the bots a comma list names (empty otherwise). */
    toMany,
    /** Bots already listed while picking the next one. */
    chosen,
    /** Picker rows: the "all" option (when offered) then matching bots. */
    options,
    activeIdx,
    setActiveIdx,
    menuVisible,
    closeMenu: useCallback(() => setMenuClosed(true), []),
    reopenMenu: useCallback(() => setMenuClosed(false), []),
    listId,
    activeOptionSlug: menuVisible ? optionKey(options[activeIdx]) : null,
    sending,
    error,
    onDraftEdited,
    choose,
    add: useCallback((option: RecipientOption) => choose(option, true), [choose]),
    clearRecipient,
    send,
    handleKeyDown,
  };
}

export type DirectMessageState = ReturnType<typeof useDirectMessage>;
