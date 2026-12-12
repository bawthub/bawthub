"use client";

import React from "react";
import { BrainCircuit } from "lucide-react";
import { SettingsSegmentRow } from "@/lib/ui";
import {
  REASONING_WINDOW_MODE_OPTIONS,
  useReasoningWindowMode,
} from "./reasoning/reasoningWindowMode";
import { useTouchDevice } from "./viewport/useTouchDevice";

// Touch has no draggable pop-out, so the picker is In reply / Hide.
const TOUCH_MODE_OPTIONS = REASONING_WINDOW_MODE_OPTIONS.filter((o) => o.value !== "popout");

function ReasoningWindowModeControl(): React.ReactElement {
  const [mode, setMode] = useReasoningWindowMode();
  const isTouch = useTouchDevice();
  const options = isTouch ? TOUCH_MODE_OPTIONS : REASONING_WINDOW_MODE_OPTIONS;
  const activeValue = isTouch && mode === "popout" ? "inline" : mode;

  return (
    <SettingsSegmentRow
      icon={BrainCircuit}
      label="Reasoning"
      options={options}
      value={activeValue}
      onChange={setMode}
    />
  );
}

export default React.memo(ReasoningWindowModeControl);
