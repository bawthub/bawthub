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
  onUserOverride,
}: {
  call: ToolActivityCall;
  density: ToolCardDensity | null;
  defaultExpanded: boolean;
  mustStayOpen?: boolean;
  isContainer?: boolean;
  /** Header-only until the reader opens it or chose Full (a queued delivery). */
  holdCollapsed?: boolean;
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
  // TASK-3764: only the tool's own run counts toward the delay, not the time the
  // model spends writing the call or the call spends waiting its turn.
  const running = pending && !isWritingArgs(call) && !isToolQueued(call);
  const { ready: previewReady, pin: pinPreview } = useDelayedToolPreview(
    running && density === "minimal" && current.override === null && !mustStayOpen && !isContainer && !holdCollapsed,
    JSON.stringify([identity, density]),
  );
  // Reset during render, not an effect: density changes never paint stale bodies.
  if (current !== state) setState(current);
  const resolved = resolveToolCardExpansion(current, defaultExpanded, mustStayOpen, isContainer, previewReady, pending, failed);
  const held = holdCollapsed && !mustStayOpen && current.override === null && current.density !== "expanded";
  const expansion = held ? { expanded: false, hideBody: true } : resolved;
  return {
    ...expansion,
    // Automatic geometry can change within a policy (running → completed,
    // output reflow). A density/explicit override change is reader intent,
    // never a source of retained scroll room.
    layoutPolicy: JSON.stringify([density, current.override, defaultExpanded]),
    failed,
    // Styling only: a delayed Min preview is smaller and fades in once.
    // Derive this from the resolved state so manual overrides never animate.
    autoPreview: previewReady && !expansion.expanded && !expansion.hideBody,
    // Grid placement (GroupedToolCards); `expanded` keeps its anchor meaning.
    ownsRow: toolCardOwnsRow(current.density, expansion),
    // Reader interaction during the post-completion hold keeps the preview open.
    pinPreview,
    setExpanded,
  };
}
