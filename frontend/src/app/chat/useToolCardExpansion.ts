import { useCallback, useState } from "react";
import { useToolCardExpansionMemory } from "./ToolCardExpansionMemory";
import { useDelayedToolPreview } from "./useDelayedToolPreview";
import type { ToolCardDensity } from "./toolCardDensity";
import { isWritingArgs, toolCallFailed, type ToolActivityCall } from "./activity/agentActivity";
import { isToolQueued } from "./activity/toolTiming";
import { toolReaderKey } from "./toolIdentity";
import {
  isLongDraft, resolveToolCardExpansion, syncToolCardDensity, toolCardOwnsRow, type ToolCardExpansionState,
} from "./toolCardExpansion";

/** Pane-local memory is bounded independently of message retention. */
const EXPANSION_MEMORY_LIMIT = 1000;

/** Card-local overrides, shared by native and generic tool renderers. */
export function useToolCardExpansion({
  call,
  density,
  defaultExpanded,
  mustStayOpen = false,
  isContainer = false,
  opensToSummary = false,
  holdCollapsed = false,
  opensWhileWriting = true,
  followed = false,
  onUserOverride,
}: {
  call: ToolActivityCall;
  density: ToolCardDensity | null;
  defaultExpanded: boolean;
  mustStayOpen?: boolean;
  isContainer?: boolean;
  /** Open by itself it shows only a summary (a sub-agent run), so a click opens the rest. */
  opensToSummary?: boolean;
  /** Header-only until the reader opens it or chose Full (a queued delivery). */
  holdCollapsed?: boolean;
  /** May a long draft open the card? Off for a call that folds once queued. */
  opensWhileWriting?: boolean;
  /** Something is drawn after this card, so it no longer holds itself open. */
  followed?: boolean;
  onUserOverride?: () => void;
}) {
  const identity = toolReaderKey(call);
  const pending = call.status === "pending";
  const failed = toolCallFailed(call);
  const memory = useToolCardExpansionMemory();
  const [state, setState] = useState<ToolCardExpansionState>(() =>
    memory?.get(identity) || { density, override: null });
  const current = syncToolCardDensity(state, density);
  const remember = useCallback((next: ToolCardExpansionState) => {
    if (!memory) return;
    memory.delete(identity);
    memory.set(identity, next);
    if (memory.size > EXPANSION_MEMORY_LIMIT) memory.delete(memory.keys().next().value!);
  }, [identity, memory]);
  const choose = useCallback((next: ToolCardExpansionState) => {
    onUserOverride?.();
    setState(next);
    remember(next);
  }, [onUserOverride, remember]);
  const setExpanded = useCallback((expanded: boolean) => choose({ density, override: expanded }), [choose, density]);
  // TASK-3764: only the tool's own run earns a preview that stays, not the time
  // the model spends writing the call or the call spends waiting its turn.
  const writing = isWritingArgs(call);
  const running = pending && !writing && !isToolQueued(call);
  const automatic = density === "minimal" && current.override === null && !mustStayOpen && !isContainer && !holdCollapsed;
  const previewIdentity = JSON.stringify([identity, density]);
  // A preview already open stays, but none opens once something follows the card:
  // it would push that down (TASK-3873).
  const { ready: runReady } = useDelayedToolPreview(running && automatic && !followed, previewIdentity);
  // A long draft opens the card too, so the reader can watch it being written,
  // but that opening ends with the call: only a run over the delay, a failure or
  // the reader's own touch keeps the card open afterwards. It lasts through the
  // queue and the run's first second, so the card never closes and reopens. It
  // also ends when anything is drawn after the card (another call of the same
  // message), in that same render: folding later would move what follows.
  const { ready: draftReady, pinned: draftPinned, pin: pinPreview } = useDelayedToolPreview(
    writing && automatic && opensWhileWriting, previewIdentity,
  );
  const previewReady = runReady || (draftReady && ((pending && !followed) || draftPinned));
  // TASK-3873: at Min and Med a long call opens fully while it is written and
  // stays open through its queue and run. It folds when the call ends or anything
  // is drawn after it, whichever is first, in that same render, so the next card
  // or text is first painted in its final place. Only a call seen being written opens.
  const liveEnd = (density === "minimal" || density === "preview") && current.override === null && !current.closedLive
    && !mustStayOpen && !isContainer && !holdCollapsed && opensWhileWriting && pending && !followed;
  const [writtenOpen, setWrittenOpen] = useState<string | null>(null);
  const opensNow = liveEnd && writing && writtenOpen !== previewIdentity && isLongDraft(call.arguments);
  if (opensNow) setWrittenOpen(previewIdentity);
  const liveOpen = liveEnd && (opensNow || writtenOpen === previewIdentity);
  // Followed before its result is in: it takes the finished clamp height now, so
  // the result arriving later does not push what was drawn after it. At Med that
  // goes for every such call, however short; a call nothing follows reserves none.
  const [foldedEarly, setFoldedEarly] = useState<string | null>(null);
  const foldsEarly = pending && followed && (density === "preview" || writtenOpen === previewIdentity || runReady);
  if (foldsEarly && foldedEarly !== previewIdentity) setFoldedEarly(previewIdentity);
  // Reset during render, not an effect: density changes never paint stale bodies.
  if (current !== state) setState(current);
  const resolved = resolveToolCardExpansion(current, defaultExpanded, mustStayOpen, isContainer, previewReady, pending, failed, liveOpen);
  const held = holdCollapsed && !mustStayOpen && current.override === null && current.density !== "expanded";
  // An Agent card is open without anyone opening it, for the nested tools. While
  // its prompt is written there are none, so it shows the small draft: a tall
  // pane would open by itself and shrink to the summary a moment later.
  const smallDraft = isContainer && writing && !mustStayOpen && current.override === null
    && (density === "minimal" || density === "preview");
  const expansion = held ? { expanded: false, hideBody: true }
    : smallDraft ? { expanded: false, hideBody: false } : resolved;
  // A click on a folded card or its preview opens all of it; the next one puts it
  // back. Any other card that opened by itself folds first. Full has no such state.
  const fullView = !!current.full && expansion.expanded;
  const toggle = () => {
    if (current.full) {
      // What was a preview may have failed or grown since, and would now open by itself.
      // Closed during the call it stays closed: one line at Min, the preview at Med.
      const untouched: ToolCardExpansionState = pending && density === "minimal" && !isContainer
        ? { density, override: false }
        : { density, override: current.full.restore, closedLive: pending };
      const reopens = resolveToolCardExpansion(
        untouched, defaultExpanded, mustStayOpen, isContainer, previewReady, pending, failed,
      ).expanded;
      choose(reopens && !opensToSummary ? { density, override: false } : untouched);
    } else if ((expansion.expanded && !opensToSummary) || density === "expanded") setExpanded(!expansion.expanded);
    else choose({ density, override: true, full: { restore: current.override } });
  };
  const autoPreview = previewReady && !expansion.expanded && !expansion.hideBody;
  return {
    ...expansion,
    // Automatic geometry can change within a policy (running → completed,
    // output reflow). A density/explicit override change is reader intent,
    // never a source of retained scroll room.
    layoutPolicy: JSON.stringify([density, current.override, defaultExpanded]),
    failed,
    // Open on its own for a call being written or run: shows the live text.
    liveOpen,
    // Folded at the clamp's full height, whether or not the result is in.
    fullClamp: (foldsEarly || foldedEarly === previewIdentity) && !expansion.expanded && !expansion.hideBody,
    // Styling only: a delayed Min preview is smaller and fades in once.
    // Derive this from the resolved state so manual overrides never animate.
    autoPreview,
    // Still showing the draft: until the run itself earns the preview, so a
    // quick call never swaps bodies just before it folds.
    draftPreview: smallDraft || (autoPreview && pending && !runReady),
    // Grid placement (GroupedToolCards); `expanded` keeps its anchor meaning.
    ownsRow: toolCardOwnsRow(current.density, smallDraft ? resolved : expansion),
    // Touching a card that opened for its draft keeps it open after the call.
    // Once folded it stays so: a press that opened its preview would slide the
    // header out from under the click (TASK-4483).
    pinPreview: pending && !followed ? pinPreview : undefined,
    setExpanded,
    /** Opened by the reader at Min or Med: nothing is cut. */
    fullView,
    toggle,
  };
}
