"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { ArrowDown, ArrowDownToLine, ArrowUp, Check, ChevronDown, ChevronUp, Layers3, ListStart, Loader2, MessageSquare, ScanLine, X } from "lucide-react";
import type { MessageNavigationFilter, PromptSeekDirection } from "./promptSeek";
import { isEditableElement, isKeyboardScrollKey } from "./scrollInput";

export type ChatNavigationMode = "page" | MessageNavigationFilter;

export interface ChatNavigatorBarProps {
  /** Show the Latest action (the reader has left the live tail). */
  showLatest: boolean;
  isLocked: boolean;
  onLatest: () => void;
  /** Stepping is offered once there is more than one screen of history. */
  navigationEnabled: boolean;
  mode: ChatNavigationMode;
  onModeChange: (mode: ChatNavigationMode) => void;
  canGoPrevious: boolean;
  canGoNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  seekingDirection?: PromptSeekDirection | null;
  failedDirection?: PromptSeekDirection | null;
  /** The transcript scroller. A deliberate scroll gesture on it (wheel,
   *  finger drag, scroll key) re-expands a collapsed bar; layout-driven
   *  scroll events never do. */
  scrollContainerRef?: RefObject<HTMLElement | null>;
}

const modes = [
  { value: "page", noun: "page", label: "Pages", icon: Layers3, detail: "One screen, with overlap" },
  { value: "messages", noun: "message", label: "Messages", icon: MessageSquare, detail: "Every message, both sides" },
  { value: "prompts", noun: "prompt", label: "User Prompts", icon: ScanLine, detail: "Only what you typed" },
  { value: "turns", noun: "turn", label: "Any Prompts", icon: ListStart, detail: "Yours, bot messages and wake-ups" },
] as const;

// Compact 36 px visuals with 44 px hit boxes: the ::after layer extends each
// control 4 px above and below, into the row's padding (Codex review).
// ::after is placed from the padding box, so a 1 px-bordered control needs 5 px.
const hitBox = "relative after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']";
const borderedHitBox = "relative after:absolute after:inset-x-0 after:-inset-y-[5px] after:content-['']";
// The labelled bar needs about 340 px; below 380 px viewports (the slot loses
// the composer's side padding) Latest and the step-size button go icon-only so
// the controls stay packed instead of overlapping. Titles and aria-labels keep
// their names.
const narrowLabel = "max-[379px]:sr-only";
const narrowIconOnly = "max-[379px]:w-11 max-[379px]:justify-center max-[379px]:px-0";
const segment =
  `${hitBox} flex h-9 min-w-11 items-center justify-center gap-1.5 text-white/80 transition-colors hover:bg-white/10 ` +
  "first:rounded-l-[7px] last:rounded-r-[7px] " +
  "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 " +
  "disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent";

/**
 * Conversation navigation bar (TASK-2394). It appears only while the reader
 * is away from the live tail. The glass strip docks flush above the composer
 * and lets the transcript scroll behind it. The controls stay packed and
 * centred inside the strip. While following live
 * there is no bar at all. X collapses it to a same-height strip that keeps
 * Latest and a restore button, so the reader is never stranded in history
 * and the transcript does not shift. The next deliberate scroll gesture (or
 * the restore button, or the next trip away from the tail) expands it again.
 */
export default function ChatNavigatorBar({
  showLatest, isLocked, onLatest, navigationEnabled, mode, onModeChange,
  canGoPrevious, canGoNext, onPrevious, onNext, seekingDirection = null, failedDirection = null,
  scrollContainerRef,
}: ChatNavigatorBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  // X unmounts itself; keyboard focus moves to the restore button instead of
  // falling back to the page.
  const focusRestoreRef = useRef(false);
  // Likewise the restore button hands focus to X in the expanded bar. Only a
  // focused activation moves focus; a scroll-driven reopen leaves it alone.
  const hideRef = useRef<HTMLButtonElement>(null);
  const focusHideRef = useRef(false);
  useEffect(() => {
    if (dismissed && focusRestoreRef.current) {
      focusRestoreRef.current = false;
      restoreRef.current?.focus();
    } else if (!dismissed && focusHideRef.current) {
      focusHideRef.current = false;
      hideRef.current?.focus();
    }
  }, [dismissed]);
  const menuId = useId();
  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menuOpen]);
  // While collapsed, a real scroll gesture on the transcript expands the bar.
  // Listen to input, not scroll events: collapsing or streaming can move the
  // transcript without the reader asking for anything.
  const collapsed = showLatest && dismissed;
  useEffect(() => {
    const el = scrollContainerRef?.current;
    if (!collapsed || !el) return;
    const expand = () => setDismissed(false);
    const onKey = (event: KeyboardEvent) => {
      if (!isKeyboardScrollKey(event) || isEditableElement(document.activeElement)) return;
      if (event.target instanceof Node && el.contains(event.target)) expand();
    };
    el.addEventListener("wheel", expand, { passive: true });
    el.addEventListener("touchmove", expand, { passive: true });
    window.addEventListener("keydown", onKey, true);
    return () => {
      el.removeEventListener("wheel", expand);
      el.removeEventListener("touchmove", expand);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [collapsed, scrollContainerRef]);
  // Returning to the tail re-arms the bar for the next trip into history
  // (state adjusted during render, not in an effect).
  const [wasAway, setWasAway] = useState(showLatest);
  if (wasAway !== showLatest) {
    setWasAway(showLatest);
    if (!showLatest) {
      setDismissed(false);
      setMenuOpen(false);
    }
  }
  if (!showLatest) return null;

  const latestButton = (
    <button type="button" onClick={onLatest}
      aria-label="Follow latest message" title="Return to latest and follow new messages"
      className={`${borderedHitBox} flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 text-cyan-200 transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${narrowIconOnly}`}>
      <ArrowDownToLine aria-hidden size={14} /><span className={narrowLabel}>Latest</span>
    </button>
  );
  // Reserve the decorative glass edge while keeping it out of the controls' stacking tree.
  const strip = "relative flex w-full min-w-0 justify-center px-[calc(0.25rem+1px)] pt-[calc(0.25rem+1px)] pb-1 text-caption";
  // The step-size popover keeps its own backdrop; the strip's glass is a sibling, not an ancestor.
  const surface = <span aria-hidden="true" className="floating-glass-surface pointer-events-none absolute inset-0 rounded-t-xl border border-b-0" />;

  if (dismissed) {
    // Same strip height as the expanded bar, so collapsing never moves the
    // transcript (and so never fakes a scroll that would reopen it). The
    // expanded step group is 38 px tall (36 px buttons plus its border).
    return (
      <div data-chat-navigator="" data-collapsed="" data-with-steps={navigationEnabled ? "" : undefined} className={strip}>
        {surface}
        <div className={`relative flex w-fit max-w-full min-w-0 items-center gap-1 ${navigationEnabled ? "min-h-[38px]" : ""}`}>
          {latestButton}
          <button ref={restoreRef} type="button" onClick={(event) => {
            focusHideRef.current = document.activeElement === event.currentTarget;
            setDismissed(false);
          }}
            aria-label="Show navigation" title="Show history navigation"
            className={`${hitBox} flex h-9 w-11 shrink-0 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/10 hover:text-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300`}>
            <ChevronUp aria-hidden size={16} />
          </button>
        </div>
      </div>
    );
  }

  const active = modes.find((item) => item.value === mode) ?? modes[0];
  const ActiveIcon = active.icon;
  const noun = active.noun;
  const title = (direction: PromptSeekDirection, enabled: boolean) =>
    seekingDirection === direction ? `Loading ${direction === "previous" ? "earlier" : "later"} history…`
      : failedDirection === direction ? "History failed to load. Press to retry."
        : !enabled ? (direction === "previous" ? "Start of conversation" : "End of loaded conversation")
          : `${direction === "previous" ? "Previous" : "Next"} ${noun}`;
  const stepIcon = (direction: PromptSeekDirection) =>
    seekingDirection === direction
      ? <Loader2 aria-hidden size={16} className="animate-spin motion-reduce:animate-none" />
      : direction === "previous" ? <ArrowUp aria-hidden size={16} /> : <ArrowDown aria-hidden size={16} />;

  return (
    <div
      ref={rootRef}
      data-chat-navigator=""
      data-with-steps={navigationEnabled ? "" : undefined}
      className={strip}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !menuOpen) return;
        event.stopPropagation();
        setMenuOpen(false);
        triggerRef.current?.focus();
      }}
    >
      {surface}
      <div className="relative flex w-fit max-w-full min-w-0 items-center gap-2">
      <div className="flex min-w-0 items-center gap-2 pl-1.5 text-white/60" role="status">
        <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${isLocked ? "bg-amber-300" : "bg-emerald-300"}`} />
        {/* Phones keep only the dot; the label would truncate to noise. */}
        <span className="truncate max-sm:sr-only">{isLocked ? "Reading history" : "Not at latest"}</span>
        {latestButton}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {navigationEnabled && (
          <div className="flex shrink-0 items-stretch rounded-lg border border-white/15 bg-white/5"
            role="group" aria-label="Chat navigation">
            {/* Down (next) on the left, up (previous) on the right (TASK-2488). */}
            <button type="button" className={segment} disabled={!canGoNext}
              title={title("next", canGoNext)} aria-label={`Next ${noun}`}
              aria-busy={seekingDirection === "next" || undefined} onClick={onNext}>
              {stepIcon("next")}
            </button>
            <button ref={triggerRef} type="button"
              className={`${segment} border-x border-white/10 px-2.5 text-cyan-200`}
              aria-label={`Step by ${noun}. Change step size`} aria-haspopup="menu" aria-expanded={menuOpen}
              aria-controls={menuOpen ? menuId : undefined} title="Change step size"
              onClick={() => setMenuOpen(!menuOpen)}>
              <ActiveIcon aria-hidden size={14} />
              <span className={narrowLabel}>{active.label}</span>
              <ChevronDown aria-hidden size={13} className={`transition-transform ${menuOpen ? "rotate-180" : ""}`} />
            </button>
            <button type="button" className={segment} disabled={!canGoPrevious}
              title={title("previous", canGoPrevious)} aria-label={`Previous ${noun}`}
              aria-busy={seekingDirection === "previous" || undefined} onClick={onPrevious}>
              {stepIcon("previous")}
            </button>
          </div>
        )}
        <button ref={hideRef} type="button" onClick={(event) => {
            focusRestoreRef.current = document.activeElement === event.currentTarget;
            setDismissed(true); setMenuOpen(false);
          }}
          aria-label="Hide navigation" title="Collapse navigation; scrolling brings it back"
          className={`${hitBox} flex h-9 w-11 shrink-0 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/10 hover:text-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300`}>
          <X aria-hidden size={15} />
        </button>
      </div>
      </div>
      {navigationEnabled && menuOpen && (
        <div id={menuId} role="menu" aria-label="Navigation step size"
          className="floating-glass-surface floating-prompt-preview absolute bottom-full right-0 z-30 mb-2 w-60 max-w-full rounded-xl border p-1.5">
          {modes.map((item) => (
            <button key={item.value} type="button" role="menuitemradio" aria-checked={mode === item.value}
              className={`flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                mode === item.value ? "text-cyan-200" : "text-white/80"}`}
              onClick={() => { onModeChange(item.value); setMenuOpen(false); triggerRef.current?.focus(); }}>
              <item.icon aria-hidden size={15} className="shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-label font-medium">{item.label}</span>
                <span className="block text-caption text-white/50">{item.detail}</span>
              </span>
              {mode === item.value && <Check aria-hidden size={14} className="shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
