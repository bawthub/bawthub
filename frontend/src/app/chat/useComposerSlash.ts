import { useCallback, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { parseSlash, resolveSlashOutcome, type SlashCommand } from "@/lib/slashCommands";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { runAppAction } from "../appActions/appActionStore";
import { useSlashCommands } from "./useSlashCommands";
import { useSlashCommandEditor } from "./useSlashCommandEditor";

interface UseComposerSlashArgs {
  inputValue: string;
  setInputValue: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  handleSend: (override?: string) => unknown;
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
 * draft is cleared. `/all fix your tree` opens Message bots prefilled.
 */
export function useComposerSlash({ inputValue, setInputValue, textareaRef, handleSend, dmActive }: UseComposerSlashArgs) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [closed, setClosed] = useState(false);
  // DB-backed, runtime-editable commands (falls back to defaults offline).
  const { commands, create, update, remove } = useSlashCommands();
  const slash = useMemo(() => parseSlash(inputValue, commands), [inputValue, commands]);
  const visible = !dmActive && slash.active && slash.matches.length > 0 && !closed;
  useOverlayEscape(visible, () => setClosed(true), { within: textareaRef });
  const activeCmd: SlashCommand | undefined = visible
    ? slash.matches[Math.min(activeIdx, slash.matches.length - 1)]
    : undefined;

  // Apply a pick (see resolveSlashOutcome). Returns true when a message was
  // sent or an action ran, false when the command was completed into the bar.
  const apply = useCallback(
    (cmd: SlashCommand, mode: "insert" | "run"): boolean => {
      const outcome = resolveSlashOutcome(cmd, inputValue, mode);
      setClosed(true);
      if (outcome.kind === "action") {
        setInputValue("");
        textareaRef.current?.blur();
        runAppAction(outcome.actionId, { text: outcome.text });
        return true;
      }
      if (outcome.kind === "send") {
        // Override path in handleSend never clears the draft, so clear it here.
        setInputValue("");
        void handleSend(outcome.text);
        return true;
      }
      const { text } = outcome;
      setInputValue(text);
      // Restore focus and drop the cursor at the end so params can be typed.
      const el = textareaRef.current;
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(text.length, text.length);
      });
      return false;
    },
    [inputValue, setInputValue, textareaRef, handleSend],
  );

  // Pick (click / Tab): complete the template into the bar without sending,
  // keeping any inline params ("/fwd vex 10"); the user edits and submits.
  const insertSlash = useCallback((cmd: SlashCommand) => { apply(cmd, "insert"); }, [apply]);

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
      setClosed(true);
      if (inputValue.trim() === "/") setInputValue("");
      el?.blur();
      return;
    }
    setClosed(false);
    setActiveIdx(0);
    if (!inputValue.trimStart().startsWith("/")) {
      const next = `/${inputValue}`;
      setInputValue(next);
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(1, 1);
      });
    } else {
      requestAnimationFrame(() => el?.focus());
    }
  }, [visible, inputValue, setInputValue, textareaRef]);

  // Run the highlighted command (Enter / Send): expand, merge inline args and
  // send. A command still missing a required arg (e.g. "/fwd" with no <bot>
  // <N>) is not fired half-formed; it completes into the bar like Tab.
  const runSlashCommand = useCallback((cmd: SlashCommand): boolean => apply(cmd, "run"), [apply]);

  const reopenMenu = useCallback(() => setClosed(false), []);
  const closeMenu = useCallback(() => setClosed(true), []);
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
    const n = slash.matches.length;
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
      if (activeCmd) insertSlash(activeCmd);
      return true;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      // Enter submits the highlighted command (expand + send).
      e.preventDefault();
      if (activeCmd) runSlashCommand(activeCmd);
      return true;
    }
    return false;
  };

  return {
    slash, visible, activeIdx, setActiveIdx, activeCmd, editor,
    insertSlash, runSlashCommand, toggleSlashMenu, handleKeyDown,
    reopenMenu, closeMenu, onDraftEdited,
  };
}
