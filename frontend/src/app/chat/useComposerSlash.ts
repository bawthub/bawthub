import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { findAppAction } from "@/lib/appActions";
import type { ChatActionContext } from "@/lib/appActionTypes";
import { notify } from "@/lib/notifications/notify";
import { choiceArg, matchingChoices, parseSlash, resolveSlashOutcome, type SlashCommand } from "@/lib/slashCommands";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { runAppAction } from "../appActions/appActionStore";
import type { SlashRow } from "./SlashCommandMenu";
import { useChatUiStore } from "./useChatUiStore";
import type { SendMessageOptions } from "./stream/useSendMessage";
import { useDraftSlashCommands } from "./useSlashCommands";
import { useSlashCommandEditor } from "./useSlashCommandEditor";

interface UseComposerSlashArgs {
  /** The chat its actions run in. */
  chat: ChatActionContext;
  /** Where the draft is kept. */
  draftKey: string;
  inputValue: string;
  setInputValue: (value: string) => void;
  /** The draft right now, not as last rendered. */
  readDraft: () => string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  handleSend: (override?: string, options?: SendMessageOptions) => unknown;
  /** A `/msg` draft owns the bar; the slash menu stays hidden. */
  dmActive: boolean;
}

/**
 * Slash-command state and behavior for the composer (moved out of
 * Composer.tsx for TASK-1694). Local state only (never the store): it changes
 * per keystroke like the draft and is read solely by the composer subtree, so
 * lifting it would broaden subscriptions and risk the INP regression the
 * Composer header warns about. `activeIdx` tracks the keyboard highlight;
 * `closed` lets Escape/blur dismiss the menu without clearing text (it
 * re-opens on the next keystroke / focus).
 *
 * A command bound to an app action runs that action on pick or run (click,
 * Tab, Enter, Send): the words after the trigger become its text, and the
 * draft is cleared. `/all fix your tree` opens Message bots prefilled. An action
 * that takes no text (`/limits`) leaves those words in the bar. One that can't
 * run now is dimmed with its reason, and picking it only repeats the reason.
 *
 * After "/model " the rows are the command's choices (TASK-4896), filtered by
 * the words typed; until one is picked, nothing is sent.
 */
export function useComposerSlash({ chat, draftKey, inputValue, setInputValue, readDraft, textareaRef, handleSend, dmActive }: UseComposerSlashArgs) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [closed, setClosed] = useState(false);
  // The slash button put "/ " before a message already in the bar.
  const [browsing, setBrowsing] = useState(false);
  // DB-backed, runtime-editable commands (falls back to defaults offline).
  const { commands, isLoaded, create, update, remove } = useDraftSlashCommands(draftKey);
  // That message, kept apart from the command's own words even once the name is complete.
  const under = useChatUiStore((s) => s.byBot[draftKey]?.under ?? null);
  const keepUnder = useChatUiStore((s) => s.keepUnder);
  const slash = useMemo(() => parseSlash(inputValue, commands, browsing, under), [inputValue, commands, browsing, under]);
  if (browsing && !slash.active) setBrowsing(false);
  // From here on this draft means that action, even if the command is renamed,
  // removed or replaced before it is sent. Not while the built-ins stand in: the name may be the user's own.
  const boundAction = isLoaded ? slash.exact?.actionId : undefined;
  const bindDraft = useChatUiStore((s) => s.bindDraft);
  useEffect(() => { if (boundAction) bindDraft(draftKey, { name: slash.query, actionId: boundAction }); }, [boundAction, slash.query, draftKey, bindDraft]);
  const reasonFor = (cmd: SlashCommand) => (cmd.actionId ? findAppAction(cmd.actionId)?.unavailable?.(chat) ?? null : null);

  // The command whose values are being chosen: "/model " and anything after it.
  const choosing = !browsing && slash.exact && slash.matches[0] === slash.exact && /\s/.test(inputValue)
    && choiceArg(slash.exact) && !reasonFor(slash.exact) ? slash.exact : null;
  const offered = useQuery({
    queryKey: ["slash-choices", choosing?.actionId, chat.paneId, chat.botId],
    queryFn: () => choiceArg(choosing)!.options!(chat),
    enabled: choosing !== null,
    // Read fresh each time the list opens, so the current one is right.
    staleTime: 0, gcTime: 0,
  });

  const rows: SlashRow[] = [];
  if (choosing) {
    const choices = offered.data;
    if (Array.isArray(choices)) {
      for (const choice of matchingChoices(choices, slash.argsText)) rows.push({ cmd: choosing, choice, reason: choice.unavailable });
      if (!rows.length) rows.push({ cmd: choosing, reason: `Nothing matches “${slash.argsText.trim()}”` });
    } else rows.push({ cmd: choosing, reason: choices ?? (offered.isError ? "Couldn't load the list. Try again." : "Loading…") });
  } else if (slash.active) for (const cmd of slash.matches) rows.push({ cmd, reason: reasonFor(cmd) });

  const visible = !dmActive && rows.length > 0 && !closed;
  // Dismissing takes back the "/ " the button added, leaving the message as it was.
  const closeMenu = useCallback(() => {
    setClosed(true);
    if (!browsing) return;
    setBrowsing(false);
    if (inputValue.startsWith("/ ")) setInputValue(inputValue.slice(2));
  }, [browsing, inputValue, setInputValue]);
  useOverlayEscape(visible, closeMenu, { within: textareaRef });
  const activeRow = Math.min(activeIdx, Math.max(rows.length - 1, 0));
  // What Send runs. An action's own name never goes to the bot as text, even with the menu dismissed.
  const submitRow: SlashRow | undefined = visible ? rows[activeRow]
    : !dmActive && slash.active && slash.exact?.actionId ? { cmd: slash.exact, reason: reasonFor(slash.exact) } : undefined;

  // Apply a pick (see resolveSlashOutcome). Returns true when a message was
  // sent or an action ran, false when the command was completed into the bar.
  const apply = ({ cmd, choice, reason }: SlashRow, mode: "insert" | "run"): boolean => {
    if (choosing && !visible) {
      setClosed(false);
      return false;
    }
    if (reason) {
      if (!offered.isLoading) notify.info(reason, { source: "chat", dedupeKey: `action:${cmd.actionId}` });
      return false;
    }
    const outcome = choice
      ? { kind: "action" as const, actionId: cmd.actionId!, text: "", draft: slash.kept }
      : resolveSlashOutcome(cmd, inputValue, mode, browsing, under);
    setBrowsing(false);
    setActiveIdx(0);
    const giveBack = (left: string) => {
      if (readDraft() !== left) return;
      setInputValue(inputValue);
      keepUnder(draftKey, under);
      if (cmd.actionId && slash.exact === cmd) bindDraft(draftKey, { name: slash.query, actionId: cmd.actionId });
    };
    if (outcome.kind === "action") {
      setClosed(true);
      // Blur first: it dismisses the menu, which can rewrite the draft.
      textareaRef.current?.blur();
      setInputValue(outcome.draft);
      runAppAction(outcome.actionId, { text: outcome.text, choice: choice?.value, chat, onFailed: () => giveBack(outcome.draft) });
      return true;
    }
    if (outcome.kind === "send") {
      setClosed(true);
      // Override path in handleSend never clears the draft, so clear it here.
      setInputValue(outcome.draft);
      void Promise.resolve(handleSend(outcome.text, { confirm: true })).then((sent) => { if (sent === false) giveBack(outcome.draft); });
      return true;
    }
    // A command with values to choose from lists them next.
    setClosed(!choiceArg(cmd));
    setInputValue(outcome.text);
    // Restore focus and put the cursor where the argument goes.
    const el = textareaRef.current;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(outcome.caret, outcome.caret);
    });
    return false;
  };

  // Pick (click / Tab): complete a prompt into the bar without sending,
  // keeping any inline params ("/fwd vex 10"); the user edits and submits.
  const insertSlash = (row: SlashRow) => { apply(row, "insert"); };

  // Toggle the slash palette from a tap (touch devices, where the "/" key is a
  // keyboard away and less discoverable). The button stays put while the menu
  // is open and acts as its own close control:
  //  - open  → dismiss the menu; if the draft is only the seeded "/", clear it
  //            back to empty and drop the keyboard for a clean close.
  //  - closed→ non-destructively prepend a leading "/" (cursor right after it)
  //            so parseSlash activates and the menu lists every command.
  const toggleSlashMenu = useCallback(() => {
    const el = textareaRef.current;
    if (visible) {
      closeMenu();
      if (inputValue.trim() === "/") setInputValue("");
      el?.blur();
      return;
    }
    setClosed(false);
    setActiveIdx(0);
    if (!inputValue.trimStart().startsWith("/")) {
      setBrowsing(inputValue !== "");
      setInputValue(inputValue ? `/ ${inputValue}` : "/");
      keepUnder(draftKey, inputValue);
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(1, 1);
      });
    } else {
      // Words already follow the slash ("/lim half typed"): still list commands.
      if (/\s/.test(inputValue)) setBrowsing(true);
      if (!slash.exact && !under) keepUnder(draftKey, inputValue.replace(/^\s*\/\S*\s?/, ""));
      requestAnimationFrame(() => el?.focus());
    }
  }, [visible, closeMenu, inputValue, setInputValue, textareaRef, draftKey, keepUnder, under, slash.exact]);

  // Run the highlighted command (Enter / Send): expand, merge inline args and
  // send. A command still missing a required arg (e.g. "/fwd" with no <bot>
  // <N>) is not fired half-formed; it completes into the bar like Tab.
  const runSlashCommand = (row: SlashRow): boolean => apply(row, "run");

  const reopenMenu = useCallback(() => setClosed(false), []);
  // Editing re-opens the menu (undo an Escape/blur dismiss) and resets the
  // highlight to the top, matching command-palette conventions.
  const onDraftEdited = useCallback(() => {
    setActiveIdx(0);
    setClosed(false);
  }, []);
  const editor = useSlashCommandEditor({ create, update, remove, textareaRef, reopenMenu });

  // Intercept nav keys ONLY while the menu is open; returns true when handled.
  const handleKeyDown = (e: KeyboardEvent): boolean => {
    if (!visible) return false;
    const n = rows.length;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % n);
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + n) % n);
      return true;
    }
    if (e.key === "Tab") {
      // Tab completes the highlighted command into the bar (no send).
      e.preventDefault();
      insertSlash(rows[activeRow]);
      return true;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      // Enter submits the highlighted command (expand + send).
      e.preventDefault();
      runSlashCommand(rows[activeRow]);
      return true;
    }
    return false;
  };

  return {
    slash, rows, visible, choosing: choosing !== null, activeIdx: activeRow, setActiveIdx, submitRow, editor,
    insertSlash, runSlashCommand, toggleSlashMenu, handleKeyDown,
    reopenMenu, closeMenu, onDraftEdited,
  };
}
