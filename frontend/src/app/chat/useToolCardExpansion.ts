import { useCallback, useState } from "react";
import { useToolCardExpansionMemory } from "./ToolCardExpansionMemory";
import { useDelayedToolPreview } from "./useDelayedToolPreview";
import type { ToolCardDensity } from "./toolCardDensity";
import { isWritingArgs, toolCallFailed, type ToolActivityCall } from "./activity/agentActivity";
import { isToolQueued } from "./activity/toolTiming";
import { toolReaderKey } from "./toolIdentity";
import {
  resolveToolCardExpansion, syncToolCardDensity, toolCardOwnsRow, type ToolCardExpansionState,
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
  holdCollapsed = false,
  opensWhileWriting = true,
  onUserOverride,
}: {
  call: ToolActivityCall;
  density: ToolCardDensity | null;
  defaultExpanded: boolean;
  mustStayOpen?: boolean;
  isContainer?: boolean;
  /** Header-only until the reader opens it or chose Full (a queued delivery). */
  holdCollapsed?: boolean;
  /** Min: may a long draft open the card? Off for a call that folds once queued. */
  opensWhileWriting?: boolean;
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
  const setExpanded = useCallback((expanded: boolean) => {
    onUserOverride?.();
    const next = { density, override: expanded };
    setState(next);
    remember(next);
  }, [density, onUserOverride, remember]);
  // TASK-3764: only the tool's own run earns a preview that stays, not the time
  // the model spends writing the call or the call spends waiting its turn.
  const writing = isWritingArgs(call);
  const running = pending && !writing && !isToolQueued(call);
  const automatic = density === "minimal" && current.override === null && !mustStayOpen && !isContainer && !holdCollapsed;
  const previewIdentity = JSON.stringify([identity, density]);
  const { ready: runReady } = useDelayedToolPreview(running && automatic, previewIdentity);
  // A long draft opens the card too, so the reader can watch it being written,
  // but that opening ends with the call: only a run over the delay, a failure or
  // the reader's own touch keeps the card open afterwards. It lasts through the
  // queue and the run's first second, so the card never closes and reopens.
  const { ready: draftReady, pinned: draftPinned, pin: pinPreview } = useDelayedToolPreview(
    writing && automatic && opensWhileWriting, previewIdentity,
  );
  const previewReady = runReady || (draftReady && (pending || draftPinned));
  // Reset during render, not an effect: density changes never paint stale bodies.
  if (current !== state) setState(current);
  const resolved = resolveToolCardExpansion(current, defaultExpanded, mustStayOpen, isContainer, previewReady, pending, failed);
  const held = holdCollapsed && !mustStayOpen && current.override === null && current.density !== "expanded";
  // An Agent card is open without anyone opening it, for the nested tools. While
  // its prompt is written there are none, so it shows the small draft: a tall
  // pane would open by itself and shrink to the summary a moment later.
  const smallDraft = isContainer && writing && !mustStayOpen && current.override === null
    && (density === "minimal" || density === "preview");
  const expansion = held ? { expanded: false, hideBody: true }
    : smallDraft ? { expanded: false, hideBody: false } : resolved;
  const autoPreview = previewReady && !expansion.expanded && !expansion.hideBody;
  return {
    ...expansion,
    // Automatic geometry can change within a policy (running → completed,
    // output reflow). A density/explicit override change is reader intent,
    // never a source of retained scroll room.
    layoutPolicy: JSON.stringify([density, current.override, defaultExpanded]),
    failed,
    // Styling only: a delayed Min preview is smaller and fades in once.
    // Derive this from the resolved state so manual overrides never animate.
    autoPreview,
    // Still showing the draft: until the run itself earns the preview, so a
    // quick call never swaps bodies just before it folds.
    draftPreview: smallDraft || (autoPreview && pending && !runReady),
    // Grid placement (GroupedToolCards); `expanded` keeps its anchor meaning.
    ownsRow: toolCardOwnsRow(current.density, smallDraft ? resolved : expansion),
    // Touching a card that opened for its draft keeps it open after the call.
    pinPreview,
    setExpanded,
  };
}
