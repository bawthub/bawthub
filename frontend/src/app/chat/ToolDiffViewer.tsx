"use client";

import React, { useContext } from "react";
import DiffView from "@/app/diffs/DiffView";
import { ToolResultWrapContext } from "./toolResultWrapContext";
import { useToolFullView } from "./toolFullView";

/**
 * Chat tool-card diff rendering. Thin wrapper over the shared DiffView in
 * src/lib (TASK-634 extracted the renderer so the repos dashboard reuses the
 * exact same line/word diff instead of forking it).
 */
function ToolDiffViewerImpl({
  oldValue,
  newValue,
  fullscreen = false,
}: {
  oldValue: string;
  newValue: string;
  fullscreen?: boolean;
}) {
  const lineWrap = useContext(ToolResultWrapContext);
  const uncapped = useToolFullView();
  return <DiffView oldValue={oldValue} newValue={newValue} fullscreen={fullscreen} lineWrap={lineWrap} uncapped={uncapped} />;
}

const ToolDiffViewer = React.memo(ToolDiffViewerImpl);
ToolDiffViewer.displayName = "ToolDiffViewer";
export default ToolDiffViewer;
