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
 * draft is cleared. `/all fix your tree` opens Message bots prefilled. An action
 * that takes no text (`/limits`) leaves those words in the bar.
 */
export function useComposerSlash({ inputValue, setInputValue, textareaRef, handleSend, dmActive }: UseComposerSlashArgs) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [closed, setClosed] = useState(false);
  // The slash button put "/ " before a message already in the bar.
  const [browsing, setBrowsing] = useState(false);
  // DB-backed, runtime-editable commands (falls back to defaults offline).
  const { commands, create, update, remove } = useSlashCommands();
  const slash = useMemo(() => parseSlash(inputValue, commands, browsing), [inputValue, commands, browsing]);
  if (browsing && !slash.active) setBrowsing(false);
  const visible = !dmActive && slash.active && slash.matches.length > 0 && !closed;
  // Dismissing takes back the "/ " the button added, leaving the message as it was.
  const closeMenu = useCallback(() => {
    setClosed(true);
    if (!browsing) return;
    setBrowsing(false);
    if (inputValue.startsWith("/ ")) setInputValue(inputValue.slice(2));
  }, [browsing, inputValue, setInputValue]);
  useOverlayEscape(visible, closeMenu, { within: textareaRef });
  const activeCmd: SlashCommand | undefined = visible
    ? slash.matches[Math.min(activeIdx, slash.matches.length - 1)]
    : undefined;

  // Apply a pick (see resolveSlashOutcome). Returns true when a message was
  // sent or an action ran, false when the command was completed into the bar.
  const apply = useCallback(
    (cmd: SlashCommand, mode: "insert" | "run"): boolean => {
      const outcome = resolveSlashOutcome(cmd, inputValue, mode);
      setClosed(true);
      setBrowsing(false);
      if (outcome.kind === "action") {
        // Blur first: it dismisses the menu, which can rewrite the draft.
        textareaRef.current?.blur();
        setInputValue(outcome.draft);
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
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(1, 1);
      });
    } else {
      // Words already follow the slash ("/lim half typed"): still list commands.
      if (/\s/.test(inputValue)) setBrowsing(true);
      requestAnimationFrame(() => el?.focus());
    }
  }, [visible, closeMenu, inputValue, setInputValue, textareaRef]);

  // Run the highlighted command (Enter / Send): expand, merge inline args and
  // send. A command still missing a required arg (e.g. "/fwd" with no <bot>
  // <N>) is not fired half-formed; it completes into the bar like Tab.
  const runSlashCommand = useCallback((cmd: SlashCommand): boolean => apply(cmd, "run"), [apply]);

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
