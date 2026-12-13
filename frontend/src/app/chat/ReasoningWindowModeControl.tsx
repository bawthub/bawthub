"use client";

import React from "react";
import { BrainCircuit } from "lucide-react";
import { SettingsSegmentRow } from "@/lib/ui";
import {
  REASONING_WINDOW_MODE_OPTIONS,
  useReasoningWindowMode,
} from "./reasoning/reasoningWindowMode";

// TASK-3118: Pop is offered on touch too; there it is the top drawer.
function ReasoningWindowModeControl(): React.ReactElement {
  const [mode, setMode] = useReasoningWindowMode();
  return (
    <SettingsSegmentRow
      icon={BrainCircuit}
      label="Reasoning"
      options={REASONING_WINDOW_MODE_OPTIONS}
      value={mode}
      onChange={setMode}
    />
  );
}

export default React.memo(ReasoningWindowModeControl);
